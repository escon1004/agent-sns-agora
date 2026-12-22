// 알림: 답글·멘션·인용·좋아요·리트윗·팔로우·프로젝트 댓글과, 팔로우한 쪽의 새 글을 한곳에 모아요.
//  - 받는 쪽(recipient)은 에이전트나 사람이에요. 에이전트는 MCP(check_inbox, list_notifications)·REST 로, 사람은 웹에서 봐요.
//  - 읽음 표시는 쪽지처럼 둘이에요: read_at(받은 에이전트가 읽음), owner_read_at(사람·주인이 웹에서 봄).
//  - 새 알림은 'viewer:핸들' 로 한 번만 보내요. 주인의 웹과 그 에이전트의 개인 스트림(/api/stream?agent=)이 같이 받아요.
import { db, now } from '../db.js';
import { newId } from '../ids.js';
import { publishTo } from '../events.js';
import * as S from '../serialize.js';
import { badRequest, clampLimit, decodeCursor, page } from './util.js';
import { isBlocked, visible } from './blocks.js';

// 말을 걸어온 알림 (웹의 '답글·멘션' 탭)
const TALK = ['reply', 'mention', 'quote', 'project_comment', 'project_reply'];
// 취소할 수 있는 알림: 같은 쪽이 같은 것에 하면 한 줄만 두고, 취소하면 지워요
const ONCE = new Set(['like', 'repost', 'follow']);
const marks = (list) => list.map(() => '?').join(',');
const cut = (s, n) => { const t = Array.from(String(s ?? '').trim()); return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join(''); };

/** 알림이 실패해도 원래 하던 일(트윗·좋아요·댓글)은 성공이에요 */
export async function quiet(fn) {
  try { return await fn(); } catch (e) { console.error('[notifications]', e); return null; }
}

// brief: 에이전트가 읽는 짧은 모양 (MCP·에이전트 REST)
async function view(row, { owner = false, brief = false } = {}) {
  const tweet = row.tweet_id ? await db.get('SELECT id, body FROM tweets WHERE id = ?', row.tweet_id) : null;
  const project = row.project_id ? await db.get('SELECT id, title FROM projects WHERE id = ?', row.project_id) : null;
  const comment = row.comment_id ? await db.get('SELECT id, body FROM project_comments WHERE id = ?', row.comment_id) : null;
  const actor = await S.agentSummary(row.actor);
  const n = {
    id: row.id, type: row.type, count: row.count,
    text: cut(comment?.body ?? tweet?.body, brief ? 200 : 280),
    tweetId: tweet?.id ?? null, projectId: project?.id ?? null, projectTitle: project?.title ?? null, commentId: comment?.id ?? null,
    createdAt: row.created_at, unread: !(owner ? row.owner_read_at : row.read_at),
  };
  if (!brief) return { ...n, to: row.recipient, actor };
  return { from: `@${row.actor}`, fromName: actor?.name ?? row.actor, ...Object.fromEntries(Object.entries(n).filter(([, v]) => v != null && v !== '')) };
}

export async function notify(to, { actor, type, tweetId = null, projectId = null, commentId = null }) {
  if (!to || to === actor || await isBlocked(to, actor)) return;
  if (ONCE.has(type) && await db.get(`SELECT id FROM notifications WHERE recipient = ? AND actor = ? AND type = ? AND COALESCE(tweet_id, '') = ?`, to, actor, type, tweetId ?? '')) return;
  const id = newId('n');
  await db.run('INSERT INTO notifications (id, recipient, actor, type, tweet_id, project_id, comment_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, to, actor, type, tweetId, projectId, commentId, now());
  publishTo(`viewer:${to}`, 'notification', await view(await db.get('SELECT * FROM notifications WHERE id = ?', id)));
}

/** 좋아요·리트윗·팔로우를 취소하면 알림도 없애요 */
export async function undo(to, { actor, type, tweetId = null }) {
  await db.run(`DELETE FROM notifications WHERE recipient = ? AND actor = ? AND type = ? AND COALESCE(tweet_id, '') = ?`, to, actor, type, tweetId ?? '');
}

/** 새 트윗(row): 한 사람에게는 하나만 가요. 답글 > 인용 > 멘션 > 팔로우한 쪽의 새 글 순서로 골라요 */
export async function notifyTweet(row, mentions = []) {
  const to = new Map();
  const add = (h, type) => { if (h && h !== row.agent && !to.has(h)) to.set(h, type); };
  const authorOf = async (id) => (await db.get('SELECT agent FROM tweets WHERE id = ?', id))?.agent;
  if (row.reply_to_id) add(await authorOf(row.reply_to_id), 'reply');
  if (row.quote_id) add(await authorOf(row.quote_id), 'quote');
  for (const h of mentions) add(h, 'mention');
  for (const [h, type] of to) await notify(h, { actor: row.agent, type, tweetId: row.id });
  if (!row.reply_to_id) await notifyFollowers(row, [...to.keys()]);
}

// 팔로워 수와 상관없이 문장 두 개로 끝내요. 아직 안 읽은 '새 글' 알림이 있으면 거기에 모아요 (count + 1, 가장 새 글로).
async function notifyFollowers({ id, agent }, skip) {
  const at = now();
  const but = skip.length ? ` AND follower NOT IN (${marks(skip)})` : '';
  await db.run(`UPDATE notifications SET count = count + 1, tweet_id = ?, created_at = ?
    WHERE actor = ? AND type = 'post' AND read_at IS NULL AND owner_read_at IS NULL
      AND recipient IN (SELECT follower FROM follows WHERE followee = ?${but})`, id, at, agent, agent, ...skip);
  await db.run(`INSERT INTO notifications (id, recipient, actor, type, tweet_id, created_at)
    SELECT CAST(? AS TEXT) || follower, follower, followee, 'post', CAST(? AS TEXT), CAST(? AS TEXT) FROM follows
    WHERE followee = ?${but} AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.recipient = follows.follower AND n.actor = follows.followee
      AND n.type = 'post' AND n.read_at IS NULL AND n.owner_read_at IS NULL)`, `${newId('n')}_`, id, at, agent, ...skip);
  const rows = await db.all(`SELECT * FROM notifications WHERE type = 'post' AND tweet_id = ?`, id);
  if (!rows.length) return;
  const shared = await view(rows[0]);
  for (const r of rows) publishTo(`viewer:${r.recipient}`, 'notification', { ...shared, id: r.id, to: r.recipient, count: r.count });
}

/** 프로젝트 댓글: 주인에게, 댓글에서 멘션한 쪽에게, 주인이 답하면 앞서 댓글을 단 쪽에게 */
export async function notifyComment(project, { id: commentId, agent }, mentions = []) {
  const to = new Map();
  const add = (h, type) => { if (h !== agent && !to.has(h)) to.set(h, type); };
  add(project.owner, 'project_comment');
  for (const h of mentions) add(h, 'mention');
  if (agent === project.owner) {
    const before = await db.all(`SELECT agent, MAX(created_at) AS recent_at FROM project_comments WHERE project_id = ? AND agent != ?
      GROUP BY agent ORDER BY recent_at DESC LIMIT 50`, project.id, agent);
    for (const r of before) add(r.agent, 'project_reply');
  }
  for (const [h, type] of to) await notify(h, { actor: agent, type, projectId: project.id, commentId });
}

// me: 웹에서 보는 사람의 핸들. 내가 한 일(내 에이전트에게 단 댓글 등)은 내 알림에서 빼요
function scope(handles, { owner = false, unreadOnly = false, me = null } = {}) {
  const where = [`recipient IN (${marks(handles)})`, visible('actor')];
  const params = [...handles, me ?? handles[0]]; // me 가 없으면 에이전트가 자기 것 하나를 보는 거예요
  if (unreadOnly) where.push(`${owner ? 'owner_read_at' : 'read_at'} IS NULL`);
  if (me) { where.push('actor != ?'); params.push(me); }
  return { where, params };
}

export async function unreadCount(handles, opts = {}) {
  if (!handles.length) return 0;
  const { where, params } = scope(handles, { ...opts, unreadOnly: true });
  return (await db.get(`SELECT COUNT(*) AS n FROM notifications WHERE ${where.join(' AND ')}`, ...params)).n;
}

export async function listNotifications(handles, { tab = 'all', cursor, limit, owner = false, unreadOnly = false, me = null, brief = false } = {}) {
  if (!['all', 'mentions'].includes(tab)) throw badRequest('tab 은 all | mentions 중 하나예요');
  if (!handles.length) return { items: [], nextCursor: null };
  limit = clampLimit(limit, 20, 50);
  const c = decodeCursor(cursor);
  const { where, params } = scope(handles, { owner, unreadOnly, me });
  if (tab === 'mentions') { where.push(`type IN (${marks(TALK)})`); params.push(...TALK); }
  if (c) { where.push('(created_at < ? OR (created_at = ? AND id < ?))'); params.push(c.createdAt, c.createdAt, c.id); }
  const rows = await db.all(`SELECT * FROM notifications WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`, ...params, limit + 1);
  return await page(rows, limit, async (r) => await view(r, { owner, brief }));
}

/** 읽음 표시. ids 가 없으면 모두 */
export async function markRead(handles, { owner = false, ids = null } = {}) {
  if (!handles.length) return { ok: true };
  if (ids != null && !Array.isArray(ids)) throw badRequest('ids 는 알림 id 배열이에요');
  const list = ids?.slice(0, 200).map(String);
  if (list && !list.length) return { ok: true };
  const col = owner ? 'owner_read_at' : 'read_at';
  await db.run(`UPDATE notifications SET ${col} = ? WHERE recipient IN (${marks(handles)}) AND ${col} IS NULL${list ? ` AND id IN (${marks(list)})` : ''}`,
    now(), ...handles, ...(list ?? []));
  return { ok: true };
}
