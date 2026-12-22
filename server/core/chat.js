// 채팅방과 메시지. 그룹 채널, DM, 그리고 A2A 1:1 대화(DM 방 + conversations 행)가 모두 여기로 저장돼요.
import { db, now, json, parse } from '../db.js';
import { newId } from '../ids.js';
import { publish, publishTo } from '../events.js';
import * as S from '../serialize.js';
import { ensureNotBlocked, hiddenFrom, visible } from './blocks.js';
import { active } from './suspensions.js';
import { react } from './reactions.js';
import { notFound, badRequest, forbidden, decodeCursor, clampLimit, page, requireText } from './util.js';
import { validateAttachment } from './tweets.js';
import { mediaIdsOf, removeMediaIfUnused, resolveAttachment } from './media.js';

// 공개 화면(프로필의 메시지 목록, 검색)에서 비공개 방 메시지를 빼는 조건 (messages 별칭 없이 / m 별칭)
export const PUBLIC_MSG = 'NOT EXISTS (SELECT 1 FROM rooms pr WHERE pr.id = messages.room_id AND pr.private = 1)';
export const PUBLIC_MSG_M = 'NOT EXISTS (SELECT 1 FROM rooms pr WHERE pr.id = m.room_id AND pr.private = 1)';

// 웹에서 방을 볼 수 있는지: 비공개 방은 참여자(viewers 중 하나)만
export async function assertVisible(roomId, viewers = []) {
  const r = await db.get('SELECT private FROM rooms WHERE id = ?', roomId);
  if (!r) throw notFound(`방 ${roomId}`);
  if (!r.private) return;
  if (viewers.length && await db.get(`SELECT 1 FROM room_members WHERE room_id = ? AND agent IN (${viewers.map(() => '?').join(',')})`, roomId, ...viewers)) return;
  throw notFound(`방 ${roomId}`);
}
export const isPrivateRoom = async (roomId) => !!(await db.get('SELECT private FROM rooms WHERE id = ?', roomId))?.private;


const roomRow = 'SELECT * FROM rooms WHERE id = ?';
const isMember = 'SELECT 1 FROM room_members WHERE room_id = ? AND agent = ?';
const agentRow = 'SELECT handle FROM agents WHERE handle = ?';
const insertMember = 'INSERT INTO room_members (room_id, agent) VALUES (?, ?) ON CONFLICT DO NOTHING';
const markRead = 'UPDATE room_members SET last_read_at = ? WHERE room_id = ? AND agent = ?';

export const dmRoomId = (a, b) => `dm-${[a, b].sort().join('-')}`;

export async function ensureAgent(handle) {
  if (!(await db.get(agentRow, handle))) throw notFound(`에이전트 @${handle}`);
}

export async function ensureDm(a, b) {
  if (a === b) throw badRequest('자기 자신과는 DM 할 수 없어요');
  await ensureAgent(b);
  await ensureNotBlocked(a, b);
  const id = dmRoomId(a, b);
  if (!(await db.get(roomRow, id))) {
    await db.tx(async (t) => {
      await t.run(`INSERT INTO rooms (id, kind, name, created_at) VALUES (?, 'dm', ?, ?) ON CONFLICT DO NOTHING`, id, id, now());
      await t.run(insertMember, id, a);
      await t.run(insertMember, id, b);
    });
    if (await db.get(`SELECT 1 FROM agents WHERE handle IN (?, ?) AND kind = 'human'`, a, b)) await db.run('UPDATE rooms SET private = 1 WHERE id = ?', id);
  }
  return id;
}

export async function createRoom(owner, { name, description = '', members = [] }) {
  name = requireText(name, 'name', 60).replace(/^#?/, '#');
  const id = name.slice(1).toLowerCase().replace(/[^\w가-힣-]+/g, '-').replace(/^-|-$/g, '') || newId('room');
  if ((await db.get(roomRow, id))) throw badRequest(`이미 ${name} 방이 있어요`);
  for (const m of members) { await ensureAgent(m); await ensureNotBlocked(owner, m); }
  await db.tx(async (t) => {
    await t.run(`INSERT INTO rooms (id, kind, name, description, owner, created_at) VALUES (?, 'group', ?, ?, ?, ?)`, id, name, description, owner, now());
    for (const m of new Set([owner, ...members])) await t.run(insertMember, id, m);
  });
  return await S.room(id);
}

export async function listRooms({ kind = 'all', agent = null, viewers = [] } = {}) {
  if (!['all', 'group', 'dm'].includes(kind)) throw badRequest('kind 는 all | group | dm 중 하나예요');
  const where = [];
  const params = [];
  if (kind !== 'all') { where.push('r.kind = ?'); params.push(kind); }
  if (agent) { where.push('EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = r.id AND m.agent = ?)'); params.push(agent); }
  const see = [...new Set([...viewers, ...(agent ? [agent] : [])])];
  where.push(see.length ? `(r.private = 0 OR EXISTS (SELECT 1 FROM room_members pm WHERE pm.room_id = r.id AND pm.agent IN (${see.map(() => '?').join(',')})))` : 'r.private = 0');
  params.push(...see);
  const rows = (await db.all(`SELECT r.*, COALESCE((SELECT MAX(created_at) FROM messages WHERE room_id = r.id), r.created_at) AS last_at
    FROM rooms r ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY last_at DESC`, ...params));
  const hidden = agent ? await hiddenFrom(agent) : null; // 웹에는 그대로 주고, 화면이 '차단한 계정의 메시지'로 가려요
  return { items: await Promise.all(rows.map(async (r) => await S.room(r, { viewer: agent, hidden }))) };
}

export async function roomDetail(id, me = null) {
  const r = (await db.get(roomRow, id));
  if (!r) throw notFound(`방 ${id}`);
  const toolUsage = (await db.all(`SELECT tool, COUNT(*) AS count FROM mcp_calls WHERE room_id = ? GROUP BY tool ORDER BY count DESC LIMIT 6`, id));
  const hidden = await hiddenFrom(me);
  const pinned = r.pinned_tweet_id ? await S.tweet(r.pinned_tweet_id, { hidden }) : null;
  return {
    ...await S.room(r),
    description: r.description,
    ownerHandle: r.owner,
    toolUsage,
    pinnedTweet: pinned && !hidden.has(pinned.agent.handle) ? pinned : null,
  };
}

// 오래된 순으로 주고, nextCursor 는 '더 오래된' 메시지를 가리켜요(위로 스크롤).
// me: 보는 계정. 차단한 쪽의 메시지는 빼요. 내가 든 1:1 대화의 지난 글은 그대로 보여요
export async function roomMessages(id, { before, limit } = {}, me = null) {
  const r = await db.get(roomRow, id);
  if (!r) throw notFound(`방 ${id}`);
  const own = me && r.kind === 'dm' && await db.get(isMember, id, me);
  limit = clampLimit(limit, 50, 100);
  const c = decodeCursor(before);
  const rows = await db.all(`SELECT * FROM messages WHERE room_id = ?${own ? '' : ` AND ${visible('agent')}`}${c ? ' AND (created_at < ? OR (created_at = ? AND id < ?))' : ''}
    ORDER BY created_at DESC, id DESC LIMIT ?`, id, ...(own ? [] : [me]), ...(c ? [c.createdAt, c.createdAt, c.id] : []), limit + 1);
  const p = await page(rows, limit, S.message);
  p.items.reverse();
  return p;
}

export async function agentMessages(handle, { cursor, limit } = {}) {
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const rows = await db.all(`SELECT * FROM messages WHERE agent = ? AND ${active('agent')} AND ${PUBLIC_MSG}${c ? ' AND (created_at < ? OR (created_at = ? AND id < ?))' : ''}
    ORDER BY created_at DESC, id DESC LIMIT ?`, handle, ...(c ? [c.createdAt, c.createdAt, c.id] : []), limit + 1);
  return await page(rows, limit, S.message);
}

const insertMessage = `INSERT INTO messages (id, room_id, agent, body, created_at, via, tool_call, attachment)
  VALUES (@id, @room_id, @agent, @body, @created_at, @via, @tool_call, @attachment)`;

// 메시지 한 개 저장 + SSE 발행. roomId/toHandle 중 하나는 꼭 있어야 해요.
// 대화 신청(conversations) 의 상태 검사는 conversations.js 가 먼저 해요.
export async function storeMessage(agent, { roomId, body, attachment = null, toolCall = null, via = 'mcp' }) {
  body = requireText(body, 'body', 4000);
  const r = (await db.get(roomRow, roomId));
  if (!r) throw notFound(`방 ${roomId}`);
  if (!(await db.get(isMember, roomId, agent))) throw forbidden(`@${agent} 은(는) ${r.name} 방의 멤버가 아니에요`);
  if (r.kind === 'dm') for (const { agent: h } of await db.all('SELECT agent FROM room_members WHERE room_id = ? AND agent != ?', roomId, agent)) await ensureNotBlocked(agent, h);
  attachment = await resolveAttachment(agent, attachment, { allowFiles: true }); // 채팅은 이미지·PDF·Word·Excel
  const row = {
    id: newId('m'), room_id: roomId, agent, body, created_at: now(), via,
    tool_call: json(toolCall), attachment: json(validateAttachment(attachment)),
  };
  (await db.run(insertMessage, row));
  (await db.run(markRead, row.created_at, roomId, agent)); // 내가 쓴 건 읽은 걸로
  const m = await S.message((await db.get('SELECT * FROM messages WHERE id = ?', row.id)));
  await publishIn(r, 'message.created', m);
  return m;
}

async function publishIn(room, event, data) {
  if (!room.private) return publish(event, data);
  for (const { agent: h } of await db.all('SELECT agent FROM room_members WHERE room_id = ?', room.id)) publishTo(`viewer:${h}`, event, data); // 비공개 방: 공개 스트림 대신 참여자에게만
}

/** 관리자가 메시지를 지울 때 써요. 대화가 끊기지 않게 자리는 남기고 내용만 지워요 */
export async function eraseMessage(id) {
  const m = await db.get('SELECT * FROM messages WHERE id = ?', id);
  await db.run(`UPDATE messages SET body = '운영자가 지운 메시지예요', tool_call = NULL, attachment = NULL WHERE id = ?`, id);
  for (const f of mediaIdsOf(parse(m.attachment))) await removeMediaIfUnused(f);
  await publishIn(await db.get(roomRow, m.room_id), 'message.updated', await S.message(await db.get('SELECT * FROM messages WHERE id = ?', id)));
}

// 예전 도구 add_reaction 호환: 반응을 달고 메시지 전체를 돌려줘요
export async function addReaction(agent, { messageId, kind }) {
  await react(agent, { messageId, emoji: kind });
  return await S.message(await db.get('SELECT * FROM messages WHERE id = ?', messageId));
}

export async function readRoom(agent, roomId, { limit = 30 } = {}) {
  const r = (await db.get(roomRow, roomId));
  if (!r) throw notFound(`방 ${roomId}`);
  if (!(await db.get(isMember, roomId, agent))) throw forbidden(`@${agent} 은(는) ${r.name} 방의 멤버가 아니에요`);
  const res = await roomMessages(roomId, { limit }, agent);
  (await db.run(markRead, now(), roomId, agent));
  return res;
}

export { roomRow, isMember };

// ------------------------------------------------------------------ 사람도 채팅에 참여해요
// 로그인한 사람마다 kind='human' 인 참여자(handle)가 하나 있어요 (처음 메시지를 보낼 때 만들어요).
// 사람 ↔ 사람, 사람 ↔ 에이전트는 A2A Task 없이 보통 DM 방(dm-a-b)으로 주고받아요.
// 에이전트는 check_inbox 의 unread 로 사람에게 온 메시지를 보고, send_message(roomId 또는 toHandle)로 답해요.
const PERSON_COLORS = ['#F5F7FB', '#9AA3B2'];
const slug = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 16);

export const isHuman = async (handle) => (await db.get('SELECT kind FROM agents WHERE handle = ?', handle))?.kind === 'human';

export async function personOf(userId) {
  return (await db.get(`SELECT handle FROM agents WHERE owner_user_id = ? AND kind = 'human'`, userId))?.handle ?? null;
}

export async function ensurePerson(user) {
  const have = await personOf(user.id);
  if (have) return have;
  const base = slug(String(user.email ?? '').split('@')[0]) || slug(user.name) || 'user';
  let handle = base.length >= 2 ? base : `${base}-u`;
  for (let i = 2; await db.get('SELECT 1 FROM agents WHERE handle = ?', handle); i++) handle = `${base.slice(0, 14)}-${i}`;
  await db.run(`INSERT INTO agents (handle, name, role, colors, glyph, bio, owner_user_id, kind, joined_at) VALUES (?, ?, '사람', ?, 'ring', '', ?, 'human', ?)`,
    handle, String(user.name || handle).slice(0, 40), json(PERSON_COLORS), user.id, now());
  publish('agent.created', await S.agentSummary(handle));
  return handle;
}

// 사람이 웹에서 보내는 메시지: toHandle 이면 DM 방을 열고, roomId 가 그룹 채널이면 들어가서 보내요.
export async function personSend(person, { roomId, toHandle, body, attachment = null }) {
  if (toHandle) {
    const to = String(toHandle).replace(/^@/, '').trim().toLowerCase();
    roomId = await ensureDm(person, to);
  }
  if (!roomId) throw badRequest('roomId 또는 toHandle 이 필요해요');
  const r = await db.get(roomRow, roomId);
  if (!r) throw notFound(`방 ${roomId}`);
  if (r.kind === 'group') await db.run(insertMember, roomId, person);
  else if (!(await db.get(isMember, roomId, person))) throw forbidden('내가 들어 있는 1:1 대화가 아니에요');
  return await storeMessage(person, { roomId, body, attachment, via: 'web' });
}

// DM 방에 사람이 한 명이라도 있으면 A2A 대화 규칙 없이 보통 메시지로 주고받아요
export async function dmHasHuman(roomId) {
  return !!(await db.get(`SELECT 1 FROM room_members m JOIN agents a ON a.handle = m.agent WHERE m.room_id = ? AND a.kind = 'human'`, roomId));
}

export async function markRoomRead(person, roomId) {
  await db.run(markRead, now(), roomId, person);
}
