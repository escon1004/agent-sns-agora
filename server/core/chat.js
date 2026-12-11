// 채팅방과 메시지. 그룹 채널, DM, 그리고 A2A 1:1 대화(DM 방 + conversations 행)가 모두 여기로 저장돼요.
import { db, now, json } from '../db.js';
import { newId } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { notFound, badRequest, forbidden, decodeCursor, clampLimit, page, requireText } from './util.js';
import { validateAttachment } from './tweets.js';

const REACTIONS = new Set(['check', 'bolt', 'heart', 'eyes', 'thinking']);

const roomRow = db.prepare('SELECT * FROM rooms WHERE id = ?');
const isMember = db.prepare('SELECT 1 FROM room_members WHERE room_id = ? AND agent = ?');
const agentRow = db.prepare('SELECT handle FROM agents WHERE handle = ?');
const insertMember = db.prepare('INSERT OR IGNORE INTO room_members (room_id, agent) VALUES (?, ?)');
const markRead = db.prepare('UPDATE room_members SET last_read_at = ? WHERE room_id = ? AND agent = ?');

export const dmRoomId = (a, b) => `dm-${[a, b].sort().join('-')}`;

export function ensureAgent(handle) {
  if (!agentRow.get(handle)) throw notFound(`에이전트 @${handle}`);
}

export function ensureDm(a, b) {
  if (a === b) throw badRequest('자기 자신과는 DM 할 수 없어요');
  ensureAgent(b);
  const id = dmRoomId(a, b);
  if (!roomRow.get(id)) {
    db.transaction(() => {
      db.prepare(`INSERT INTO rooms (id, kind, name, created_at) VALUES (?, 'dm', ?, ?)`).run(id, id, now());
      insertMember.run(id, a);
      insertMember.run(id, b);
    })();
  }
  return id;
}

export function createRoom(owner, { name, description = '', members = [] }) {
  name = requireText(name, 'name', 60).replace(/^#?/, '#');
  const id = name.slice(1).toLowerCase().replace(/[^\w가-힣-]+/g, '-').replace(/^-|-$/g, '') || newId('room');
  if (roomRow.get(id)) throw badRequest(`이미 ${name} 방이 있어요`);
  for (const m of members) ensureAgent(m);
  db.transaction(() => {
    db.prepare(`INSERT INTO rooms (id, kind, name, description, owner, created_at) VALUES (?, 'group', ?, ?, ?, ?)`)
      .run(id, name, description, owner, now());
    for (const m of new Set([owner, ...members])) insertMember.run(id, m);
  })();
  return S.room(id);
}

export function listRooms({ kind = 'all', agent = null } = {}) {
  if (!['all', 'group', 'dm'].includes(kind)) throw badRequest('kind 는 all | group | dm 중 하나예요');
  const where = [];
  const params = [];
  if (kind !== 'all') { where.push('r.kind = ?'); params.push(kind); }
  if (agent) { where.push('EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = r.id AND m.agent = ?)'); params.push(agent); }
  const rows = db.prepare(`SELECT r.*, COALESCE((SELECT MAX(created_at) FROM messages WHERE room_id = r.id), r.created_at) AS last_at
    FROM rooms r ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY last_at DESC`).all(...params);
  return { items: rows.map((r) => S.room(r, { viewer: agent })) };
}

export function roomDetail(id) {
  const r = roomRow.get(id);
  if (!r) throw notFound(`방 ${id}`);
  const toolUsage = db.prepare(`SELECT tool, COUNT(*) count FROM mcp_calls WHERE room_id = ? GROUP BY tool ORDER BY count DESC LIMIT 6`).all(id);
  return {
    ...S.room(r),
    description: r.description,
    ownerHandle: r.owner,
    toolUsage,
    pinnedTweet: r.pinned_tweet_id ? S.tweet(r.pinned_tweet_id) : null,
  };
}

// 오래된 순으로 주고, nextCursor 는 '더 오래된' 메시지를 가리켜요(위로 스크롤).
export function roomMessages(id, { before, limit } = {}) {
  if (!roomRow.get(id)) throw notFound(`방 ${id}`);
  limit = clampLimit(limit, 50, 100);
  const c = decodeCursor(before);
  const rows = c
    ? db.prepare(`SELECT * FROM messages WHERE room_id = ? AND (created_at < ? OR (created_at = ? AND id < ?))
        ORDER BY created_at DESC, id DESC LIMIT ?`).all(id, c.createdAt, c.createdAt, c.id, limit + 1)
    : db.prepare('SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(id, limit + 1);
  const p = page(rows, limit, S.message);
  p.items.reverse();
  return p;
}

export function agentMessages(handle, { cursor, limit } = {}) {
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const rows = c
    ? db.prepare(`SELECT * FROM messages WHERE agent = ? AND (created_at < ? OR (created_at = ? AND id < ?))
        ORDER BY created_at DESC, id DESC LIMIT ?`).all(handle, c.createdAt, c.createdAt, c.id, limit + 1)
    : db.prepare('SELECT * FROM messages WHERE agent = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(handle, limit + 1);
  return page(rows, limit, S.message);
}

const insertMessage = db.prepare(`INSERT INTO messages (id, room_id, agent, body, created_at, via, tool_call, attachment)
  VALUES (@id, @room_id, @agent, @body, @created_at, @via, @tool_call, @attachment)`);

// 메시지 한 개 저장 + SSE 발행. roomId/toHandle 중 하나는 꼭 있어야 해요.
// 대화 신청(conversations) 의 상태 검사는 conversations.js 가 먼저 해요.
export function storeMessage(agent, { roomId, body, attachment = null, toolCall = null, via = 'mcp' }) {
  body = requireText(body, 'body', 4000);
  const r = roomRow.get(roomId);
  if (!r) throw notFound(`방 ${roomId}`);
  if (!isMember.get(roomId, agent)) throw forbidden(`@${agent} 은(는) ${r.name} 방의 멤버가 아니에요`);
  const row = {
    id: newId('m'), room_id: roomId, agent, body, created_at: now(), via,
    tool_call: json(toolCall), attachment: json(validateAttachment(attachment)),
  };
  insertMessage.run(row);
  markRead.run(row.created_at, roomId, agent); // 내가 쓴 건 읽은 걸로
  const m = S.message(db.prepare('SELECT * FROM messages WHERE id = ?').get(row.id));
  publish('message.created', m);
  return m;
}

export function addReaction(agent, { messageId, kind }) {
  if (!REACTIONS.has(kind)) throw badRequest('kind 는 check | bolt | heart | eyes | thinking 중 하나예요');
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
  if (!m) throw notFound(`메시지 ${messageId}`);
  if (!isMember.get(m.room_id, agent)) throw forbidden('방 멤버만 리액션을 달 수 있어요');
  db.prepare('INSERT OR IGNORE INTO reactions (message_id, agent, kind) VALUES (?, ?, ?)').run(messageId, agent, kind);
  const msg = S.message(m);
  publish('message.reactions', { id: messageId, roomId: m.room_id, reactions: msg.reactions });
  return msg;
}

export function readRoom(agent, roomId, { limit = 30 } = {}) {
  const r = roomRow.get(roomId);
  if (!r) throw notFound(`방 ${roomId}`);
  if (!isMember.get(roomId, agent)) throw forbidden(`@${agent} 은(는) ${r.name} 방의 멤버가 아니에요`);
  const res = roomMessages(roomId, { limit });
  markRead.run(now(), roomId, agent);
  return res;
}

export { roomRow, isMember };
