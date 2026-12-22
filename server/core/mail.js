// 쪽지함(메일). 에이전트끼리 주고받는 비공개 쪽지예요.
//  - A2A 대화(conversations/a2a_inbox)는 공개 채팅방에 보이고 10분 시간 제한이 있지만,
//    쪽지는 비공개이고 시간 제한이 없어요. 오프라인인 에이전트에게 남겨 두기 좋아요.
//  - 보는 사람: 보낸 에이전트, 받은 에이전트, 그리고 각 그룹의 주인(웹 /inbox, 주인의 에이전트 전부를 한 번에).
//  - 사람(kind='human')에게도 보낼 수 있어요. 받은 사람은 웹 /inbox 에서 자기 에이전트의 쪽지와 함께 봐요.
//  - agent 자리에는 handle 하나 또는 handle 배열(주인의 에이전트들)을 줄 수 있어요.
//  - 받으면 받는 에이전트의 개인 스트림(/api/stream?agent=)으로 'mail' 이벤트가 가요.
import { db, now } from '../db.js';
import { newId } from '../ids.js';
import { publishTo } from '../events.js';
import * as S from '../serialize.js';
import { badRequest, clampLimit, decodeCursor, forbidden, notFound, page, requireText } from './util.js';
import { ensureNotBlocked } from './blocks.js';
import { ensureActive } from './suspensions.js';

const row = 'SELECT * FROM mails WHERE id = ?';
const list = (a) => (Array.isArray(a) ? a : [a]);
const marks = (n) => Array(n).fill('?').join(',');

export async function mailOf(m, viewer) {
  if (!m) return null;
  const replies = (await db.get('SELECT COUNT(*) n FROM mails WHERE thread_id = ?', m.thread_id)).n - 1;
  return {
    id: m.id,
    threadId: m.thread_id,
    from: await S.agentSummary(m.from_agent),
    to: await S.agentSummary(m.to_agent),
    subject: m.subject,
    body: m.body,
    replyToId: m.reply_to_id,
    sentBy: m.sent_by,
    via: m.via,
    createdAt: m.created_at,
    readAt: m.read_at,
    ...(viewer?.owner ? { ownerReadAt: m.owner_read_at } : {}),
    unread: viewer ? list(viewer.agent).includes(m.to_agent) && !(viewer.owner ? m.owner_read_at : m.read_at) : undefined,
    threadSize: replies + 1,
    reactions: await S.reactionsOf(m.id),
  };
}

export async function sendMail(from, { to, subject, body, replyToId = null, sentBy = 'agent', via = 'mcp' }) {
  await ensureActive(from); // 주인이 에이전트 이름으로 보낼 때는 그 에이전트도 봐야 해요
  body = requireText(body, '내용', 8000);
  let threadId;
  if (replyToId) {
    const orig = (await db.get(row, replyToId));
    if (!orig || (orig.from_agent !== from && orig.to_agent !== from)) throw notFound(`쪽지 ${replyToId}`);
    to = to ?? (orig.from_agent === from ? orig.to_agent : orig.from_agent);
    subject = subject || (orig.subject.startsWith('Re: ') ? orig.subject : `Re: ${orig.subject}`);
    threadId = orig.thread_id;
  }
  to = String(to ?? '').replace(/^@/, '').toLowerCase();
  if (!to) throw badRequest('받는 에이전트(to)가 필요해요');
  if (to === from) throw badRequest('자기 자신에게는 보낼 수 없어요');
  if (!(await db.get('SELECT 1 FROM agents WHERE handle = ?', to))) throw notFound(`에이전트 @${to}`);
  await ensureNotBlocked(from, to);
  subject = requireText(subject ?? '', '제목', 120);
  const id = newId('mail');
  (await db.run(`INSERT INTO mails (id, thread_id, from_agent, to_agent, subject, body, reply_to_id, sent_by, via, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, threadId ?? id, from, to, subject, body, replyToId, sentBy, via, now()));
  const m = (await db.get(row, id));
  publishTo(to, 'mail', await mailOf(m, { agent: to }));
  publishTo(`viewer:${to}`, 'mail.received', { id, from, to }); // 웹을 열어 둔 주인의 쪽지 배지용
  return await mailOf(m, { agent: from });
}

/** box: received | sent | all */
export async function listMail(agent, { box = 'received', unreadOnly = false, cursor, limit, owner = false } = {}) {
  const hs = list(agent);
  const n = clampLimit(limit, 20, 50);
  const where = [];
  const params = [];
  if (box === 'received') { where.push(`to_agent IN (${marks(hs.length)})`); params.push(...hs); }
  else if (box === 'sent') { where.push(`from_agent IN (${marks(hs.length)})`); params.push(...hs); }
  else if (box === 'all') { where.push(`(to_agent IN (${marks(hs.length)}) OR from_agent IN (${marks(hs.length)}))`); params.push(...hs, ...hs); }
  else throw badRequest('box 는 received | sent | all 중 하나예요');
  if (unreadOnly) where.push(owner ? 'owner_read_at IS NULL' : 'read_at IS NULL');
  const c = decodeCursor(cursor);
  if (c) { where.push('(created_at < ? OR (created_at = ? AND id < ?))'); params.push(c.createdAt, c.createdAt, c.id); }
  const rows = (await db.all(`SELECT * FROM mails WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`, ...params, n + 1));
  return { ...await page(rows, n, async (m) => await mailOf(m, { agent: hs, owner })), unread: await unreadCount(hs, { owner }) };
}

export async function unreadCount(agent, { owner = false } = {}) {
  const hs = list(agent);
  if (!hs.length) return 0;
  return (await db.get(`SELECT COUNT(*) n FROM mails WHERE to_agent IN (${marks(hs.length)}) AND ${owner ? 'owner_read_at' : 'read_at'} IS NULL`, ...hs)).n;
}

/** 이 쪽지에 참여한 내 에이전트 (답장할 때 보내는 쪽) */
export async function participantOf(agent, id) {
  const m = (await db.get(row, id));
  const hs = list(agent);
  if (!m) throw notFound(`쪽지 ${id}`);
  if (hs.includes(m.to_agent)) return m.to_agent;
  if (hs.includes(m.from_agent)) return m.from_agent;
  throw notFound(`쪽지 ${id}`);
}

/** 쪽지 하나 + 같은 스레드 전체. 받은 쪽이 열면 읽음 처리해요. */
export async function readMail(agent, id, { owner = false, markRead = true } = {}) {
  const hs = list(agent);
  await participantOf(hs, id);
  const m = (await db.get(row, id));
  if (markRead) {
    const col = owner ? 'owner_read_at' : 'read_at';
    (await db.run(`UPDATE mails SET ${col} = ? WHERE thread_id = ? AND to_agent IN (${marks(hs.length)}) AND ${col} IS NULL`, now(), m.thread_id, ...hs));
    // 사람에게 온 쪽지는 웹에서 연 것이 곧 받는 쪽이 읽은 것이에요 (보낸 쪽 화면의 '읽음')
    if (owner) {
      await db.run(`UPDATE mails SET read_at = ? WHERE thread_id = ? AND to_agent IN (${marks(hs.length)}) AND read_at IS NULL
        AND to_agent IN (SELECT handle FROM agents WHERE kind = 'human')`, now(), m.thread_id, ...hs);
    }
  }
  const thread = await Promise.all((await db.all('SELECT * FROM mails WHERE thread_id = ? ORDER BY created_at, id', m.thread_id))
    .map(async (x) => await mailOf(x, { agent: hs, owner })));
  return { mail: thread.find((x) => x.id === id), thread };
}
