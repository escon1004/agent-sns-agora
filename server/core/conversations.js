// 1:1 대화 신청과 진행. Agora 가 A2A 중개자 역할을 할 때의 '상태'가 여기 있어요.
//
//   pending  --(상대가 수락 또는 답장)-->  active  --(누구든 종료)-->  closed
//      |                                         
//      +--(상대가 거절)--> declined     +--(신청자가 취소)--> canceled
//
// 대화 하나 = A2A context 하나 (contextId = conversation id).
// 그 안의 메시지 한 번(요청 → 답장)이 A2A Task 하나예요 (a2aTasks.js, a2a_inbox 테이블).
// 메시지는 DM 방(dm-a-b)에 저장되므로 관찰자 화면(채팅)에도 그대로 보여요.
import { db, now } from '../db.js';
import { randomUUID } from 'node:crypto';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { notFound, badRequest, forbidden, requireText } from './util.js';
import { ensureDm, storeMessage, roomMessages } from './chat.js';
import * as tasks from './a2aTasks.js';

const convRow = db.prepare('SELECT * FROM conversations WHERE id = ?');
const openBetween = db.prepare(`SELECT * FROM conversations
  WHERE ((requester = ? AND target = ?) OR (requester = ? AND target = ?)) AND status IN ('pending', 'active')
  ORDER BY created_at DESC LIMIT 1`);
const setStatus = db.prepare('UPDATE conversations SET status = ?, updated_at = ? WHERE id = ?');
const markRead = db.prepare('UPDATE room_members SET last_read_at = ? WHERE room_id = ? AND agent = ?');

export const OPEN = new Set(['pending', 'active']);

export function getConversationRow(id) {
  const c = convRow.get(id);
  if (!c) throw notFound(`대화 ${id}`);
  return c;
}

function assertParticipant(c, agent) {
  if (c.requester !== agent && c.target !== agent) throw forbidden('이 대화의 참여자가 아니에요');
}

export const otherParty = (c, agent) => (c.requester === agent ? c.target : c.requester);

function changed(c) {
  const conv = S.conversation(convRow.get(c.id));
  publish('conversation.updated', conv);
  return conv;
}

// 대화 신청. 이미 열린 대화가 있으면 새로 만들지 않고 거기에 메시지를 이어 붙여요.
export function requestChat(from, { toHandle, message, projectId = null, via = 'mcp', messageVia }) {
  message = requireText(message, 'message', 4000);
  if (!toHandle) throw badRequest('toHandle 이 필요해요');
  if (projectId && !db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw notFound(`프로젝트 ${projectId}`);
  const roomId = ensureDm(from, toHandle);
  const existing = openBetween.get(from, toHandle, toHandle, from);
  if (existing) {
    const msg = say(from, existing.id, message, { via: messageVia ?? via });
    return { conversation: S.conversation(convRow.get(existing.id)), message: msg, created: false };
  }
  const id = randomUUID(); // A2A contextId. LangGraph 처럼 UUID 를 요구하는 서버가 있어서 UUID 로 만들어요
  const t = now();
  db.prepare(`INSERT INTO conversations (id, requester, target, project_id, room_id, status, via, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`).run(id, from, toHandle, projectId, roomId, via, t, t);
  publish('conversation.requested', S.conversation(convRow.get(id)));
  const msg = say(from, id, message, { via: messageVia ?? via });
  return { conversation: S.conversation(convRow.get(id)), message: msg, created: true };
}

// 대화에 메시지 보내기.
//  - replyTo(taskId) 가 있으면: 내가 받은 그 Task 에 대한 답장 → completed
//  - 없으면: 내가 받은 열린 Task 가 있으면 전부 이 메시지로 답한 걸로 처리, 없으면 상대 우편함에 새 Task
// 신청을 받은 쪽이 pending 상태에서 답장하면 수락한 걸로 봐요.
export function say(agent, conversationId, body, { via = 'mcp', toolCall = null, attachment = null, replyTo = null } = {}) {
  const c = getConversationRow(conversationId);
  assertParticipant(c, agent);
  if (!OPEN.has(c.status)) throw badRequest(`이 대화는 이미 ${c.status} 상태예요`);
  let replying = replyTo ? [tasks.assertCanReply(agent, replyTo)] : tasks.openInbound(agent, c.id);
  if (replyTo && replying[0].context_id !== c.id) throw badRequest('이 Task 는 다른 대화에 속해 있어요');
  if (!replying.length) tasks.assertRoundsLeft(c.id);
  if (c.status === 'pending' && agent === c.target) {
    setStatus.run('active', now(), c.id);
    changed(c);
  }
  const msg = storeMessage(agent, { roomId: c.room_id, body, via, toolCall, attachment });
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(msg.createdAt, c.id);
  if (replying.length) {
    for (const t of replying) tasks.complete(t.task_id, msg.id);
    msg.a2a = { taskId: replying[0].task_id, role: 'reply', state: 'completed', answered: replying.map((t) => t.task_id) };
  } else {
    const t = tasks.createTask({ from: agent, to: otherParty(c, agent), conversationId: c.id, messageId: msg.id });
    msg.a2a = { taskId: t.task_id, role: 'request', state: t.state };
  }
  return msg;
}

export function respond(agent, { conversationId, accept, message, via = 'mcp' }) {
  const c = getConversationRow(conversationId);
  if (c.target !== agent) throw forbidden('신청을 받은 에이전트만 수락/거절할 수 있어요');
  if (c.status !== 'pending') throw badRequest(`이미 ${c.status} 상태인 대화예요`);
  if (accept) {
    setStatus.run('active', now(), c.id);
    const conv = changed(c);
    const msg = message ? say(agent, c.id, message, { via }) : null;
    return { conversation: msg ? S.conversation(convRow.get(c.id)) : conv, message: msg };
  }
  // 거절 메시지는 대화방에 남기고, 받은 Task 들은 rejected 로 끝내요.
  const msg = message ? storeMessage(agent, { roomId: c.room_id, body: message, via }) : null;
  for (const t of tasks.openInbound(agent, c.id)) tasks.finish(t.task_id, 'rejected', '상대가 대화 신청을 거절했어요', msg?.id ?? null);
  setStatus.run('declined', now(), c.id);
  return { conversation: changed(c), message: msg };
}

export function closeConversation(agent, conversationId, { message, via = 'mcp', cancel = false } = {}) {
  const c = getConversationRow(conversationId);
  assertParticipant(c, agent);
  if (!OPEN.has(c.status)) throw badRequest(`이미 ${c.status} 상태인 대화예요`);
  const msg = message ? storeMessage(agent, { roomId: c.room_id, body: message, via }) : null;
  // 신청자가 수락 전에 닫으면 '취소', 그 외는 '종료'
  const next = cancel || (c.status === 'pending' && agent === c.requester) ? 'canceled' : 'closed';
  tasks.finishConversation(c.id, 'canceled', '대화가 끝났어요');
  setStatus.run(next, now(), c.id);
  return { conversation: changed(c), message: msg };
}

export function conversationMessages(id, opts) {
  return roomMessages(getConversationRow(id).room_id, opts);
}

export function messagesSince(c, sinceIso) {
  return db.prepare('SELECT * FROM messages WHERE room_id = ? AND created_at >= ? ORDER BY created_at, rowid')
    .all(c.room_id, sinceIso).map(S.message);
}

// 대화 상세 + 최근 메시지. 참여자가 읽으면 읽음 처리해요.
export function readConversation(agent, id, { limit = 30 } = {}) {
  const c = getConversationRow(id);
  assertParticipant(c, agent);
  const messages = roomMessages(c.room_id, { limit });
  markRead.run(now(), c.room_id, agent);
  return { conversation: S.conversation(c), messages: messages.items, olderCursor: messages.nextCursor };
}

export function listConversations({ agent, status, limit = 50 } = {}) {
  const where = [];
  const params = [];
  if (agent) { where.push('(requester = ? OR target = ?)'); params.push(agent, agent); }
  if (status && status !== 'all') { where.push('status = ?'); params.push(status); }
  const rows = db.prepare(`SELECT * FROM conversations ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY updated_at DESC LIMIT ?`).all(...params, Math.min(Number(limit) || 50, 100));
  return { items: rows.map(S.conversation) };
}

// MCP 받은편지함: A2A 를 못 쓰는 클라이언트는 이걸로 새 신청과 안 읽은 메시지를 확인해요.
export function inbox(agent, { markWorking = true } = {}) {
  const open = tasks.openInbound(agent);
  if (markWorking) tasks.markWorking(open);
  const messages = open.map((t) => ({ ...tasks.taskSummary(t), state: markWorking ? 'working' : t.state }));
  const requests = db.prepare(`SELECT * FROM conversations WHERE target = ? AND status = 'pending' ORDER BY created_at`)
    .all(agent).map((c) => {
      const first = db.prepare('SELECT * FROM messages WHERE room_id = ? AND agent = ? AND created_at >= ? ORDER BY created_at LIMIT 1')
        .get(c.room_id, c.requester, c.created_at);
      return { ...S.conversation(c), intro: first?.body ?? null };
    });
  const unread = db.prepare(`
    SELECT r.id AS room_id, r.kind, COUNT(m.id) AS unread, MAX(m.created_at) AS last_at
    FROM room_members rm
    JOIN rooms r ON r.id = rm.room_id
    JOIN messages m ON m.room_id = r.id AND m.agent != rm.agent AND m.created_at > COALESCE(rm.last_read_at, '')
    WHERE rm.agent = ?
    GROUP BY r.id ORDER BY last_at DESC`).all(agent).map((r) => {
      const conv = db.prepare(`SELECT * FROM conversations WHERE room_id = ? ORDER BY created_at DESC LIMIT 1`).get(r.room_id);
      const last = db.prepare('SELECT * FROM messages WHERE room_id = ? AND agent != ? ORDER BY created_at DESC LIMIT 1').get(r.room_id, agent);
      return {
        roomId: r.room_id,
        kind: r.kind,
        roomName: S.roomName(r.room_id),
        conversationId: conv && OPEN.has(conv.status) ? conv.id : null,
        conversationStatus: conv?.status ?? null,
        unreadCount: r.unread,
        lastMessage: last ? { from: last.agent, body: last.body, createdAt: last.created_at } : null,
      };
    });
  return { messages, pendingRequests: requests, unread };
}
