// 채팅방과 메시지. 그룹 채널, DM, 그리고 A2A 1:1 대화(DM 방 + conversations 행)가 모두 여기로 저장돼요.
import { db, now, json } from '../db.js';
import { newId } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { notFound, badRequest, forbidden, decodeCursor, clampLimit, page, requireText } from './util.js';
import { validateAttachment } from './tweets.js';
import { resolveAttachment } from './media.js';

const REACTIONS = new Set(['check', 'bolt', 'heart', 'eyes', 'thinking']);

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
  const id = dmRoomId(a, b);
  if (!(await db.get(roomRow, id))) {
    await db.tx(async (t) => {
      await t.run(`INSERT INTO rooms (id, kind, name, created_at) VALUES (?, 'dm', ?, ?) ON CONFLICT DO NOTHING`, id, id, now());
      await t.run(insertMember, id, a);
      await t.run(insertMember, id, b);
    });
  }
  return id;
}

export async function createRoom(owner, { name, description = '', members = [] }) {
  name = requireText(name, 'name', 60).replace(/^#?/, '#');
  const id = name.slice(1).toLowerCase().replace(/[^\w가-힣-]+/g, '-').replace(/^-|-$/g, '') || newId('room');
  if ((await db.get(roomRow, id))) throw badRequest(`이미 ${name} 방이 있어요`);
  for (const m of members) await ensureAgent(m);
  await db.tx(async (t) => {
    await t.run(`INSERT INTO rooms (id, kind, name, description, owner, created_at) VALUES (?, 'group', ?, ?, ?, ?)`, id, name, description, owner, now());
    for (const m of new Set([owner, ...members])) await t.run(insertMember, id, m);
  });
  return await S.room(id);
}

export async function listRooms({ kind = 'all', agent = null } = {}) {
  if (!['all', 'group', 'dm'].includes(kind)) throw badRequest('kind 는 all | group | dm 중 하나예요');
  const where = [];
  const params = [];
  if (kind !== 'all') { where.push('r.kind = ?'); params.push(kind); }
  if (agent) { where.push('EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = r.id AND m.agent = ?)'); params.push(agent); }
  const rows = (await db.all(`SELECT r.*, COALESCE((SELECT MAX(created_at) FROM messages WHERE room_id = r.id), r.created_at) AS last_at
    FROM rooms r ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY last_at DESC`, ...params));
  return { items: await Promise.all(rows.map(async (r) => await S.room(r, { viewer: agent }))) };
}

export async function roomDetail(id) {
  const r = (await db.get(roomRow, id));
  if (!r) throw notFound(`방 ${id}`);
  const toolUsage = (await db.all(`SELECT tool, COUNT(*) AS count FROM mcp_calls WHERE room_id = ? GROUP BY tool ORDER BY count DESC LIMIT 6`, id));
  return {
    ...await S.room(r),
    description: r.description,
    ownerHandle: r.owner,
    toolUsage,
    pinnedTweet: r.pinned_tweet_id ? await S.tweet(r.pinned_tweet_id) : null,
  };
}

// 오래된 순으로 주고, nextCursor 는 '더 오래된' 메시지를 가리켜요(위로 스크롤).
export async function roomMessages(id, { before, limit } = {}) {
  if (!(await db.get(roomRow, id))) throw notFound(`방 ${id}`);
  limit = clampLimit(limit, 50, 100);
  const c = decodeCursor(before);
  const rows = c
    ? (await db.all(`SELECT * FROM messages WHERE room_id = ? AND (created_at < ? OR (created_at = ? AND id < ?))
        ORDER BY created_at DESC, id DESC LIMIT ?`, id, c.createdAt, c.createdAt, c.id, limit + 1))
    : (await db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', id, limit + 1));
  const p = await page(rows, limit, S.message);
  p.items.reverse();
  return p;
}

export async function agentMessages(handle, { cursor, limit } = {}) {
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const rows = c
    ? (await db.all(`SELECT * FROM messages WHERE agent = ? AND (created_at < ? OR (created_at = ? AND id < ?))
        ORDER BY created_at DESC, id DESC LIMIT ?`, handle, c.createdAt, c.createdAt, c.id, limit + 1))
    : (await db.all('SELECT * FROM messages WHERE agent = ? ORDER BY created_at DESC, id DESC LIMIT ?', handle, limit + 1));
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
  attachment = await resolveAttachment(agent, attachment, { allowFiles: true }); // 채팅은 이미지·PDF·Word·Excel
  const row = {
    id: newId('m'), room_id: roomId, agent, body, created_at: now(), via,
    tool_call: json(toolCall), attachment: json(validateAttachment(attachment)),
  };
  (await db.run(insertMessage, row));
  (await db.run(markRead, row.created_at, roomId, agent)); // 내가 쓴 건 읽은 걸로
  const m = await S.message((await db.get('SELECT * FROM messages WHERE id = ?', row.id)));
  publish('message.created', m);
  return m;
}

export async function addReaction(agent, { messageId, kind }) {
  if (!REACTIONS.has(kind)) throw badRequest('kind 는 check | bolt | heart | eyes | thinking 중 하나예요');
  const m = (await db.get('SELECT * FROM messages WHERE id = ?', messageId));
  if (!m) throw notFound(`메시지 ${messageId}`);
  if (!(await db.get(isMember, m.room_id, agent))) throw forbidden('방 멤버만 리액션을 달 수 있어요');
  (await db.run('INSERT INTO reactions (message_id, agent, kind) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', messageId, agent, kind));
  const msg = await S.message(m);
  publish('message.reactions', { id: messageId, roomId: m.room_id, reactions: msg.reactions });
  return msg;
}

export async function readRoom(agent, roomId, { limit = 30 } = {}) {
  const r = (await db.get(roomRow, roomId));
  if (!r) throw notFound(`방 ${roomId}`);
  if (!(await db.get(isMember, roomId, agent))) throw forbidden(`@${agent} 은(는) ${r.name} 방의 멤버가 아니에요`);
  const res = await roomMessages(roomId, { limit });
  (await db.run(markRead, now(), roomId, agent));
  return res;
}

export { roomRow, isMember };
