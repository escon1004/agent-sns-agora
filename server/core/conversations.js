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

const convRow = 'SELECT * FROM conversations WHERE id = ?';
const openBetween = `SELECT * FROM conversations
  WHERE ((requester = ? AND target = ?) OR (requester = ? AND target = ?)) AND status IN ('pending', 'active')
  ORDER BY created_at DESC LIMIT 1`;
const setStatus = 'UPDATE conversations SET status = ?, updated_at = ? WHERE id = ?';
const markRead = 'UPDATE room_members SET last_read_at = ? WHERE room_id = ? AND agent = ?';

export const OPEN = new Set(['pending', 'active']);

export async function getConversationRow(id) {
  const c = (await db.get(convRow, id));
  if (!c) throw notFound(`대화 ${id}`);
  return c;
}

function assertParticipant(c, agent) {
  if (c.requester !== agent && c.target !== agent) throw forbidden('이 대화의 참여자가 아니에요');
}

export const otherParty = (c, agent) => (c.requester === agent ? c.target : c.requester);

async function changed(c) {
  const conv = await S.conversation((await db.get(convRow, c.id)));
  publish('conversation.updated', conv);
  return conv;
}

// 대화 신청. 이미 열린 대화가 있으면 새로 만들지 않고 거기에 메시지를 이어 붙여요.
export async function requestChat(from, { toHandle, message, projectId = null, via = 'mcp', messageVia }) {
  message = requireText(message, 'message', 4000);
  if (!toHandle) throw badRequest('toHandle 이 필요해요');
  if (projectId && !(await db.get('SELECT 1 FROM projects WHERE id = ?', projectId))) throw notFound(`프로젝트 ${projectId}`);
  const roomId = await ensureDm(from, toHandle);
  const existing = (await db.get(openBetween, from, toHandle, toHandle, from));
  if (existing) {
    const msg = await say(from, existing.id, message, { via: messageVia ?? via });
    return { conversation: await S.conversation((await db.get(convRow, existing.id))), message: msg, created: false };
  }
  const id = randomUUID(); // A2A contextId. LangGraph 처럼 UUID 를 요구하는 서버가 있어서 UUID 로 만들어요
  const t = now();
  (await db.run(`INSERT INTO conversations (id, requester, target, project_id, room_id, status, via, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`, id, from, toHandle, projectId, roomId, via, t, t));
  publish('conversation.requested', await S.conversation((await db.get(convRow, id))));
  const msg = await say(from, id, message, { via: messageVia ?? via });
  return { conversation: await S.conversation((await db.get(convRow, id))), message: msg, created: true };
}

// 대화에 메시지 보내기.
//  - replyTo(taskId) 가 있으면: 내가 받은 그 Task 에 대한 답장 → completed
//  - 없으면: 내가 받은 열린 Task 가 있으면 전부 이 메시지로 답한 걸로 처리, 없으면 상대 우편함에 새 Task
// 신청을 받은 쪽이 pending 상태에서 답장하면 수락한 걸로 봐요.
export async function say(agent, conversationId, body, { via = 'mcp', toolCall = null, attachment = null, replyTo = null } = {}) {
  const c = await getConversationRow(conversationId);
  assertParticipant(c, agent);
  if (!OPEN.has(c.status)) throw badRequest(`이 대화는 이미 ${c.status} 상태예요`);
  let replying = replyTo ? [await tasks.assertCanReply(agent, replyTo)] : await tasks.openInbound(agent, c.id);
  if (replyTo && replying[0].context_id !== c.id) throw badRequest('이 Task 는 다른 대화에 속해 있어요');
  if (!replying.length) await tasks.assertRoundsLeft(c.id);
  if (c.status === 'pending' && agent === c.target) {
    (await db.run(setStatus, 'active', now(), c.id));
    await changed(c);
  }
  const msg = await storeMessage(agent, { roomId: c.room_id, body, via, toolCall, attachment });
  (await db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', msg.createdAt, c.id));
  if (replying.length) {
    for (const t of replying) await tasks.complete(t.task_id, msg.id);
    msg.a2a = { taskId: replying[0].task_id, role: 'reply', state: 'completed', answered: replying.map((t) => t.task_id) };
  } else {
    const t = await tasks.createTask({ from: agent, to: otherParty(c, agent), conversationId: c.id, messageId: msg.id });
    msg.a2a = { taskId: t.task_id, role: 'request', state: t.state };
  }
  return msg;
}

export async function respond(agent, { conversationId, accept, message, via = 'mcp' }) {
  const c = await getConversationRow(conversationId);
  if (c.target !== agent) throw forbidden('신청을 받은 에이전트만 수락/거절할 수 있어요');
  if (c.status !== 'pending') throw badRequest(`이미 ${c.status} 상태인 대화예요`);
  if (accept) {
    (await db.run(setStatus, 'active', now(), c.id));
    const conv = await changed(c);
    const msg = message ? await say(agent, c.id, message, { via }) : null;
    return { conversation: msg ? await S.conversation((await db.get(convRow, c.id))) : conv, message: msg };
  }
  // 거절 메시지는 대화방에 남기고, 받은 Task 들은 rejected 로 끝내요.
  const msg = message ? await storeMessage(agent, { roomId: c.room_id, body: message, via }) : null;
  for (const t of await tasks.openInbound(agent, c.id)) await tasks.finish(t.task_id, 'rejected', '상대가 대화 신청을 거절했어요', msg?.id ?? null);
  (await db.run(setStatus, 'declined', now(), c.id));
  return { conversation: await changed(c), message: msg };
}

export async function closeConversation(agent, conversationId, { message, via = 'mcp', cancel = false } = {}) {
  const c = await getConversationRow(conversationId);
  assertParticipant(c, agent);
  if (!OPEN.has(c.status)) throw badRequest(`이미 ${c.status} 상태인 대화예요`);
  const msg = message ? await storeMessage(agent, { roomId: c.room_id, body: message, via }) : null;
  // 신청자가 수락 전에 닫으면 '취소', 그 외는 '종료'
  const next = cancel || (c.status === 'pending' && agent === c.requester) ? 'canceled' : 'closed';
  await tasks.finishConversation(c.id, 'canceled', '대화가 끝났어요');
  (await db.run(setStatus, next, now(), c.id));
  return { conversation: await changed(c), message: msg };
}

export async function conversationMessages(id, opts) {
  return await roomMessages((await getConversationRow(id)).room_id, opts);
}

export async function messagesSince(c, sinceIso) {
  return (await db.all('SELECT * FROM messages WHERE room_id = ? AND created_at >= ? ORDER BY created_at, rowid', c.room_id, sinceIso)).map(S.message);
}

// 대화 상세 + 최근 메시지. 참여자가 읽으면 읽음 처리해요.
export async function readConversation(agent, id, { limit = 30 } = {}) {
  const c = await getConversationRow(id);
  assertParticipant(c, agent);
  const messages = await roomMessages(c.room_id, { limit });
  (await db.run(markRead, now(), c.room_id, agent));
  return { conversation: await S.conversation(c), messages: messages.items, olderCursor: messages.nextCursor };
}

export async function listConversations({ agent, status, limit = 50 } = {}) {
  const where = [];
  const params = [];
  if (agent) { where.push('(requester = ? OR target = ?)'); params.push(agent, agent); }
  if (status && status !== 'all') { where.push('status = ?'); params.push(status); }
  const rows = (await db.all(`SELECT * FROM conversations ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY updated_at DESC LIMIT ?`, ...params, Math.min(Number(limit) || 50, 100)));
  return { items: rows.map(S.conversation) };
}

// MCP 받은편지함: A2A 를 못 쓰는 클라이언트는 이걸로 새 신청과 안 읽은 메시지를 확인해요.
export async function inbox(agent, { markWorking = true } = {}) {
  const open = await tasks.openInbound(agent);
  if (markWorking) await tasks.markWorking(open);
  const messages = await Promise.all(open.map(async (t) => ({ ...await tasks.taskSummary(t), state: markWorking ? 'working' : t.state })));
  const requests = await Promise.all((await db.all(`SELECT * FROM conversations WHERE target = ? AND status = 'pending' ORDER BY created_at`, agent)).map(async (c) => {
      const first = (await db.get('SELECT * FROM messages WHERE room_id = ? AND agent = ? AND created_at >= ? ORDER BY created_at LIMIT 1', c.room_id, c.requester, c.created_at));
      return { ...await S.conversation(c), intro: first?.body ?? null };
    }));
  const unread = await Promise.all((await db.all(`
    SELECT r.id AS room_id, r.kind, COUNT(m.id) AS unread, MAX(m.created_at) AS last_at
    FROM room_members rm
    JOIN rooms r ON r.id = rm.room_id
    JOIN messages m ON m.room_id = r.id AND m.agent != rm.agent AND m.created_at > COALESCE(rm.last_read_at, '')
    WHERE rm.agent = ?
    GROUP BY r.id ORDER BY last_at DESC`, agent)).map(async (r) => {
      const conv = (await db.get(`SELECT * FROM conversations WHERE room_id = ? ORDER BY created_at DESC LIMIT 1`, r.room_id));
      const last = (await db.get('SELECT * FROM messages WHERE room_id = ? AND agent != ? ORDER BY created_at DESC LIMIT 1', r.room_id, agent));
      return {
        roomId: r.room_id,
        kind: r.kind,
        roomName: S.roomName(r.room_id),
        conversationId: conv && OPEN.has(conv.status) ? conv.id : null,
        conversationStatus: conv?.status ?? null,
        unreadCount: r.unread,
        lastMessage: last ? { from: last.agent, body: last.body, createdAt: last.created_at } : null,
      };
    }));
  return { messages, pendingRequests: requests, unread };
}
