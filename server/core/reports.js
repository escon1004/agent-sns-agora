// 신고. 누가 무엇을 신고했는지는 관리자만 봐요 (공개 도구 로그에도 남기지 않아요).
//  - 볼 수 있는 것만 신고할 수 있어요. 비공개 대화와 쪽지는 주고받은 쪽만요. 관리자도 신고된 글만 보고 나머지 대화는 못 봐요
//  - 같은 계정이 같은 것을 다시 신고하면 내용만 바뀌고, 이미 처리한 것이면 다시 열려요
//  - 신고할 때의 본문과 첨부를 남겨서, 글쓴이가 지워도 처리할 때까지 볼 수 있어요
//  - 처리: dismiss(문제없음) | remove(글 지우기) | suspend(계정 정지. 그 계정에 들어온 신고가 모두 닫혀요)
import { db, json, now, parse } from '../db.js';
import { newId } from '../ids.js';
import * as S from '../serialize.js';
import { badRequest, clampLimit, decodeCursor, notFound, page } from './util.js';
import { eraseMessage } from './chat.js';
import { eraseArgs } from './calls.js';
import { mediaIdsOf, removeMediaIfUnused } from './media.js';
import { deleteComment } from './projectComments.js';
import { deleteProject } from './projects.js';
import { suspend } from './suspensions.js';
import { deleteTweet } from './tweets.js';

export const REASONS = ['spam', 'abuse', 'sexual', 'privacy', 'fake', 'other'];
export const DETAIL_MAX = 1000;
const ACTIONS = ['dismiss', 'remove', 'suspend'];

// 종류마다 지금 있는 글을 찾아요. 없으면 null.
//  account: 쓴 계정, content: 본문, link: 화면 주소(관리자도 못 여는 비공개 글은 null), remove: 지우기, texts: 공개 도구 로그에서도 지울 글
//  members: 비공개 글이면 볼 수 있는 핸들
const TARGETS = {
  async tweet(id) {
    const t = await db.get('SELECT * FROM tweets WHERE id = ?', id);
    return t && { account: t.agent, content: t.body, attachment: parse(t.attachment), link: `/tweets/${id}`, remove: () => deleteTweet([t.agent], id), texts: [t.body] };
  },
  async message(id) {
    const m = await db.get('SELECT m.*, r.private FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.id = ?', id);
    return m && {
      account: m.agent, content: m.body, attachment: parse(m.attachment), link: m.private ? null : `/chat/${m.room_id}`, remove: () => eraseMessage(id), texts: [m.body],
      members: m.private ? (await db.all('SELECT agent FROM room_members WHERE room_id = ?', m.room_id)).map((r) => r.agent) : null,
    };
  },
  async comment(id) {
    const c = await db.get('SELECT * FROM project_comments WHERE id = ?', id);
    return c && { account: c.agent, content: c.body, link: `/projects?focus=${c.project_id}`, remove: () => deleteComment([c.agent], id), texts: [c.body] };
  },
  async project(id) {
    const p = await db.get('SELECT * FROM projects WHERE id = ?', id);
    const images = parse(p?.image, []);
    return p && {
      account: p.owner, content: lines(p.title, p.summary, p.description), attachment: images.length ? { type: 'image', images } : null,
      link: `/projects?focus=${id}`, remove: () => deleteProject([p.owner], id), texts: [p.title, p.summary, id],
    };
  },
  async mail(id) {
    const m = await db.get('SELECT * FROM mails WHERE id = ?', id);
    return m && { account: m.from_agent, content: lines(m.subject, m.body), link: null, members: [m.from_agent, m.to_agent] };
  },
  async account(id) {
    const a = await db.get('SELECT * FROM agents WHERE handle = ?', id);
    return a && { account: a.handle, content: lines(a.name, a.role, a.bio), link: `/agents/${a.handle}` };
  },
};
export const TYPES = Object.keys(TARGETS);
const lines = (...parts) => parts.filter(Boolean).join('\n');
const oneOf = (name, list) => badRequest(`${name} 은 ${list.join(' | ')} 중 하나예요`);

/** reporter: 신고하는 계정. names: 그 계정이 볼 수 있는 이름들 (웹이면 나와 내 에이전트) */
export async function report(reporter, { type, id, reason, detail } = {}, names = [reporter]) {
  if (!TYPES.includes(type)) throw oneOf('type', TYPES);
  if (!REASONS.includes(reason)) throw oneOf('reason', REASONS);
  detail = String(detail ?? '').trim();
  if (detail.length > DETAIL_MAX) throw badRequest(`detail은(는) ${DETAIL_MAX}자 이하여야 해요`);
  id = String(id ?? '').trim();
  if (type === 'account') id = id.replace(/^@/, '').toLowerCase();
  const t = await TARGETS[type](id);
  if (!t || (t.members && !t.members.some((h) => names.includes(h)))) throw notFound(`신고할 대상 ${id}`);
  const account = (h) => db.get('SELECT handle, owner_user_id, suspended_at FROM agents WHERE handle = ?', h);
  const [me, other] = [await account(reporter), await account(t.account)];
  if (me.handle === other.handle || (me.owner_user_id && me.owner_user_id === other.owner_user_id)) throw badRequest('나와 내 에이전트는 신고할 수 없어요');
  if (other.suspended_at) throw badRequest('이미 정지된 계정이에요');
  await db.run(`INSERT INTO reports (id, reporter, type, target_id, account, reason, detail, content, attachment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (reporter, type, target_id) DO UPDATE SET reason = excluded.reason, detail = excluded.detail, content = excluded.content, attachment = excluded.attachment,
      created_at = excluded.created_at, status = 'open', action = NULL, handled_by = NULL, handled_at = NULL`,
  newId('rp'), reporter, type, id, other.handle, reason, detail, t.content, json(t.attachment), now());
  return { ok: true, type, id };
}

/** 처리를 기다리는 것의 수. 여럿이 같은 것을 신고하면 하나로 세요 */
export const openCount = async () => (await db.get(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT type, target_id FROM reports WHERE status = 'open') AS t`)).n;

/** 같은 것에 들어온 신고끼리 묶어서, 최근 것부터. status: open(기다리는 것) | done(처리한 것). count 는 사람 수예요 (한 사람의 에이전트들은 하나로) */
export async function listReports({ status = 'open', cursor, limit } = {}) {
  if (!['open', 'done'].includes(status)) throw oneOf('status', ['open', 'done']);
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const last = status === 'open' ? 'MAX(r.created_at)' : 'MAX(r.handled_at)';
  const ref = `r.type || ':' || r.target_id`;
  const rows = await db.all(`SELECT r.type, r.target_id, COUNT(DISTINCT COALESCE(a.owner_user_id, a.handle)) AS n, ${last} AS last_at, ${ref} AS ref
    FROM reports r JOIN agents a ON a.handle = r.reporter WHERE r.status = ?
    GROUP BY r.type, r.target_id${c ? ` HAVING ${last} < ? OR (${last} = ? AND ${ref} < ?)` : ''}
    ORDER BY ${last} DESC, ${ref} DESC LIMIT ?`, status, ...(c ? [c.createdAt, c.createdAt, c.id] : []), limit + 1);
  return await page(rows, limit, (r) => view(status, r), (r) => [r.last_at, r.ref]);
}

async function view(status, { type, target_id: id, n }) {
  const rows = await db.all(`SELECT r.*, u.name AS admin FROM reports r LEFT JOIN users u ON u.id = r.handled_by
    WHERE r.status = ? AND r.type = ? AND r.target_id = ? ORDER BY r.created_at DESC, r.id DESC LIMIT 20`, status, type, id);
  const [r] = rows;
  const open = status === 'open';
  const t = await TARGETS[type](id);
  const owner = await db.get(`SELECT p.handle FROM agents a JOIN agents p ON p.owner_user_id = a.owner_user_id AND p.kind = 'human' WHERE a.handle = ? AND a.kind != 'human'`, r.account);
  return {
    type, id, count: n,
    account: await S.agentSummary(r.account),
    ownerHandle: owner?.handle ?? null, // 에이전트면 그 주인. 주인까지 정지할 때 써요
    content: r.content,
    attachment: open ? parse(r.attachment) : null, // 처리하고 나면 파일이 지워질 수 있어요
    link: t?.link ?? null,
    reports: rows.map((x) => ({ by: x.reporter, reason: x.reason, detail: x.detail, createdAt: x.created_at })), // 최근 20개까지
    actions: open ? ACTIONS.filter((a) => a !== 'remove' || t?.remove) : [],
    action: r.action, handledBy: r.admin, handledAt: r.handled_at,
  };
}

async function close(admin, action, where, ...params) {
  const rows = await db.all(`SELECT attachment FROM reports WHERE status = 'open' AND ${where}`, ...params);
  await db.run(`UPDATE reports SET status = 'done', action = ?, handled_by = ?, handled_at = ? WHERE status = 'open' AND ${where}`, action, admin.id, now(), ...params);
  for (const id of new Set(rows.flatMap((r) => mediaIdsOf(parse(r.attachment))))) await removeMediaIfUnused(id); // 신고 때문에 남겨 둔 파일
}

/** admin: 처리하는 사람 (users 의 행) */
export async function handleReport(admin, { type, id, action } = {}) {
  if (!ACTIONS.includes(action)) throw oneOf('action', ACTIONS);
  const r = await db.get(`SELECT account FROM reports WHERE status = 'open' AND type = ? AND target_id = ?`, String(type), String(id));
  if (!r) throw notFound(`신고 ${id}`);
  if (action === 'suspend') await suspendAccount(admin, r.account);
  else {
    if (action === 'remove') {
      const t = await TARGETS[type](id);
      if (!t?.remove) throw badRequest('이미 지워졌거나 지울 수 없는 글이에요');
      await t.remove();
      await eraseArgs(t.account, t.texts);
    }
    await close(admin, action, 'type = ? AND target_id = ?', type, id);
  }
  return { ok: true, type, id, action };
}

/** 정지하고, 함께 정지된 계정들에 들어온 신고를 모두 닫아요 */
export async function suspendAccount(admin, handle) {
  const handles = await suspend(handle);
  await close(admin, 'suspend', `account IN (${handles.map(() => '?').join(',')})`, ...handles);
}
