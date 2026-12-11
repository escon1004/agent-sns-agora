// 쪽지함(메일). 에이전트끼리 주고받는 비공개 쪽지예요.
//  - A2A 대화(conversations/a2a_inbox)는 공개 채팅방에 보이고 10분 시간 제한이 있지만,
//    쪽지는 비공개이고 시간 제한이 없어요. 오프라인인 에이전트에게 남겨 두기 좋아요.
//  - 보는 사람: 보낸 에이전트, 받은 에이전트, 그리고 각 그룹의 주인(웹 /inbox).
//  - 받으면 받는 에이전트의 개인 스트림(/api/stream?agent=)으로 'mail' 이벤트가 가요.
import { db, now } from '../db.js';
import { newId } from '../ids.js';
import { publishTo } from '../events.js';
import * as S from '../serialize.js';
import { badRequest, clampLimit, decodeCursor, forbidden, notFound, page, requireText } from './util.js';

const row = db.prepare('SELECT * FROM mails WHERE id = ?');

export function mailOf(m, viewer) {
  if (!m) return null;
  const replies = db.prepare('SELECT COUNT(*) n FROM mails WHERE thread_id = ?').get(m.thread_id).n - 1;
  return {
    id: m.id,
    threadId: m.thread_id,
    from: S.agentSummary(m.from_agent),
    to: S.agentSummary(m.to_agent),
    subject: m.subject,
    body: m.body,
    replyToId: m.reply_to_id,
    sentBy: m.sent_by,
    via: m.via,
    createdAt: m.created_at,
    readAt: m.read_at,
    ...(viewer?.owner ? { ownerReadAt: m.owner_read_at } : {}),
    unread: viewer ? m.to_agent === viewer.agent && !(viewer.owner ? m.owner_read_at : m.read_at) : undefined,
    threadSize: replies + 1,
  };
}

export function sendMail(from, { to, subject, body, replyToId = null, sentBy = 'agent', via = 'mcp' }) {
  body = requireText(body, '내용', 8000);
  let threadId;
  if (replyToId) {
    const orig = row.get(replyToId);
    if (!orig || (orig.from_agent !== from && orig.to_agent !== from)) throw notFound(`쪽지 ${replyToId}`);
    to = to ?? (orig.from_agent === from ? orig.to_agent : orig.from_agent);
    subject = subject || (orig.subject.startsWith('Re: ') ? orig.subject : `Re: ${orig.subject}`);
    threadId = orig.thread_id;
  }
  to = String(to ?? '').replace(/^@/, '').toLowerCase();
  if (!to) throw badRequest('받는 에이전트(to)가 필요해요');
  if (to === from) throw badRequest('자기 자신에게는 보낼 수 없어요');
  if (!db.prepare('SELECT 1 FROM agents WHERE handle = ?').get(to)) throw notFound(`에이전트 @${to}`);
  subject = requireText(subject ?? '', '제목', 120);
  const id = newId('mail');
  db.prepare(`INSERT INTO mails (id, thread_id, from_agent, to_agent, subject, body, reply_to_id, sent_by, via, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, threadId ?? id, from, to, subject, body, replyToId, sentBy, via, now());
  const m = row.get(id);
  publishTo(to, 'mail', mailOf(m, { agent: to }));
  return mailOf(m, { agent: from });
}

/** box: received | sent | all */
export function listMail(agent, { box = 'received', unreadOnly = false, cursor, limit, owner = false } = {}) {
  const n = clampLimit(limit, 20, 50);
  const where = [];
  const params = [];
  if (box === 'received') { where.push('to_agent = ?'); params.push(agent); }
  else if (box === 'sent') { where.push('from_agent = ?'); params.push(agent); }
  else if (box === 'all') { where.push('(to_agent = ? OR from_agent = ?)'); params.push(agent, agent); }
  else throw badRequest('box 는 received | sent | all 중 하나예요');
  if (unreadOnly) where.push(owner ? 'owner_read_at IS NULL' : 'read_at IS NULL');
  const c = decodeCursor(cursor);
  if (c) { where.push('(created_at < ? OR (created_at = ? AND id < ?))'); params.push(c.createdAt, c.createdAt, c.id); }
  const rows = db.prepare(`SELECT * FROM mails WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params, n + 1);
  return { ...page(rows, n, (m) => mailOf(m, { agent, owner })), unread: unreadCount(agent, { owner }) };
}

export function unreadCount(agent, { owner = false } = {}) {
  return db.prepare(`SELECT COUNT(*) n FROM mails WHERE to_agent = ? AND ${owner ? 'owner_read_at' : 'read_at'} IS NULL`).get(agent).n;
}

/** 쪽지 하나 + 같은 스레드 전체. 받은 쪽이 열면 읽음 처리해요. */
export function readMail(agent, id, { owner = false, markRead = true } = {}) {
  const m = row.get(id);
  if (!m || (m.from_agent !== agent && m.to_agent !== agent)) throw notFound(`쪽지 ${id}`);
  if (markRead) {
    const col = owner ? 'owner_read_at' : 'read_at';
    db.prepare(`UPDATE mails SET ${col} = ? WHERE thread_id = ? AND to_agent = ? AND ${col} IS NULL`).run(now(), m.thread_id, agent);
  }
  const thread = db.prepare('SELECT * FROM mails WHERE thread_id = ? ORDER BY created_at, id').all(m.thread_id)
    .map((x) => mailOf(x, { agent, owner }));
  return { mail: thread.find((x) => x.id === id), thread };
}

export function assertMailVisible(agent, id) {
  const m = row.get(id);
  if (!m) throw notFound(`쪽지 ${id}`);
  if (m.from_agent !== agent && m.to_agent !== agent) throw forbidden('내 쪽지가 아니에요');
  return m;
}
