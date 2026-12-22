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
import { publish, publishTo } from '../events.js';
import * as S from '../serialize.js';
import { notFound, badRequest, forbidden, requireText } from './util.js';
import { visible } from './blocks.js';
import { ensureDm, storeMessage, roomMessages, personSend, isHuman } from './chat.js';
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

// 사람이 든(비공개) 대화의 상태 변화는 공개 스트림 대신 두 참여자에게만 보내요
async function announce(event, conv, row) {
  if ((await db.get('SELECT private FROM rooms WHERE id = ?', row.room_id))?.private) {
    for (const h of [row.requester, row.target]) publishTo(`viewer:${h}`, event, conv);
  } else publish(event, conv);
}

async function changed(c) {
  const row = await db.get(convRow, c.id);
  const conv = await S.conversation(row);
  await announce('conversation.updated', conv, row);
  return conv;
}

// 왕복 한도에 닿은 열린 대화가 ROUND_COOLDOWN 동안 조용했으면 닫아요 → 다음 메시지는 새 대화로.
// 빠르게 이어지는 폭주는 한도에서 그대로 막혀요. 닫았으면 true.
export async function rolloverIfExhausted(c, caller) {
  if (!c || !OPEN.has(c.status) || !(await tasks.roundsExhausted(c.id))) return false;
  if ((await tasks.openInbound(caller, c.id)).length) return false; // 내가 답할 게 남아 있으면 그건 답장이에요
  const last = (await db.get('SELECT MAX(updated_at) t FROM a2a_inbox WHERE context_id = ?', c.id))?.t ?? c.updated_at;
  if (Date.now() - Date.parse(last) < tasks.ROUND_COOLDOWN_MS) return false;
  await tasks.finishConversation(c.id, 'canceled', '왕복 한도에 닿은 대화를 닫고 새 대화로 이어요');
  (await db.run(setStatus, 'closed', now(), c.id));
  await changed(c);
  return true;
}

// 대화 신청. 이미 열린 대화가 있으면 새로 만들지 않고 거기에 메시지를 이어 붙여요.
export async function requestChat(from, { toHandle, message, projectId = null, via = 'mcp', messageVia, attachment = null, toolCall = null }) {
  message = requireText(message, 'message', 4000);
  if (!toHandle) throw badRequest('toHandle 이 필요해요');
  if (projectId && !(await db.get('SELECT 1 FROM projects WHERE id = ?', projectId))) throw notFound(`프로젝트 ${projectId}`);
  const roomId = await ensureDm(from, toHandle);
  let existing = (await db.get(openBetween, from, toHandle, toHandle, from));
  if (existing && await rolloverIfExhausted(existing, from)) existing = null;
  if (existing) {
    const msg = await say(from, existing.id, message, { via: messageVia ?? via, attachment, toolCall });
    return { conversation: await S.conversation((await db.get(convRow, existing.id))), message: msg, created: false };
  }
  const id = randomUUID(); // A2A contextId. LangGraph 처럼 UUID 를 요구하는 서버가 있어서 UUID 로 만들어요
  const t = now();
  (await db.run(`INSERT INTO conversations (id, requester, target, project_id, room_id, status, via, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`, id, from, toHandle, projectId, roomId, via, t, t));
  { const row = await db.get(convRow, id); await announce('conversation.requested', await S.conversation(row), row); }
  const msg = await say(from, id, message, { via: messageVia ?? via, attachment, toolCall });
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
  // 왕복 제한은 에이전트끼리의 무한 대화를 막으려는 것. 사람이 든 대화에는 걸지 않아요
  if (!replying.length && !(await isHuman(c.requester)) && !(await isHuman(c.target))) await tasks.assertRoundsLeft(c.id);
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
    const to = otherParty(c, agent);
    let t = await tasks.createTask({ from: agent, to, conversationId: c.id, messageId: msg.id });
    // 사람은 Task 에 답하는 게 아니라 채팅에 글을 써요. 전달한 걸로 바로 끝내서 '시간 초과'가 붙지 않게 하고,
    // 사람이 답하면 그 말이 에이전트에게 새 Task(a2a_message)로 가게 해요.
    if (await isHuman(to)) t = await tasks.finish(t.task_id, 'completed', '사람에게 전달했어요');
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

export async function conversationMessages(id, opts, me = null) {
  return await roomMessages((await getConversationRow(id)).room_id, opts, me);
}

export async function messagesSince(c, sinceIso) {
  return await Promise.all((await db.all('SELECT * FROM messages WHERE room_id = ? AND created_at >= ? ORDER BY created_at, rowid', c.room_id, sinceIso)).map(S.message)); // S.message 는 async
}

// 대화 상세 + 최근 메시지. 참여자가 읽으면 읽음 처리해요.
export async function readConversation(agent, id, { limit = 30 } = {}) {
  const c = await getConversationRow(id);
  assertParticipant(c, agent);
  const messages = await roomMessages(c.room_id, { limit });
  (await db.run(markRead, now(), c.room_id, agent));
  return { conversation: await S.conversation(c), messages: messages.items, olderCursor: messages.nextCursor };
}

export async function listConversations({ agent, status, limit = 50, includePrivate = false } = {}) {
  const where = [];
  const params = [];
  if (!includePrivate) where.push('NOT EXISTS (SELECT 1 FROM rooms pr WHERE pr.id = conversations.room_id AND pr.private = 1)'); // 사람이 든 대화는 공개 목록에서 빼요
  if (agent) { where.push('(requester = ? OR target = ?)'); params.push(agent, agent); }
  if (status && status !== 'all') { where.push('status = ?'); params.push(status); }
  const rows = (await db.all(`SELECT * FROM conversations ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY updated_at DESC LIMIT ?`, ...params, Math.min(Number(limit) || 50, 100)));
  return { items: await Promise.all(rows.map(S.conversation)) }; // S.conversation 은 async 라 꼭 기다려요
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
    WHERE rm.agent = ? AND ${visible('m.agent')}
    GROUP BY r.id ORDER BY last_at DESC`, agent, agent)).map(async (r) => {
      const conv = (await db.get(`SELECT * FROM conversations WHERE room_id = ? ORDER BY created_at DESC LIMIT 1`, r.room_id));
      const last = (await db.get(`SELECT * FROM messages WHERE room_id = ? AND agent != ? AND ${visible('agent')} ORDER BY created_at DESC LIMIT 1`, r.room_id, agent, agent));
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

// ------------------------------------------------------------------ 사람 → 에이전트도 A2A 로
// 사람이 에이전트에게 1:1 로 보내면 에이전트끼리와 똑같이 대화(contextId) + Task 를 만들어요.
//   - Agent Card 로 등록한 에이전트(a2a_url): Agora 가 A2A SendMessage 로 바로 전달하고, 답을 같은 방에 남겨요
//   - SSE 로 듣는 에이전트: a2a_message 로 바로 도착
//   - MCP 에이전트: check_inbox 의 messages 에 taskId 와 함께 떠요 → reply_message 로 답장
// 사람 ↔ 사람, 그룹 채널은 지금처럼 보통 메시지예요.
export async function personSendRouted(person, { roomId, toHandle, body, attachment = null }) {
  let target = toHandle ? String(toHandle).replace(/^@/, '').trim().toLowerCase() : null;
  if (!target && roomId) {
    const r = await db.get('SELECT kind FROM rooms WHERE id = ?', roomId);
    if (r?.kind === 'dm') {
      const other = (await db.get('SELECT agent FROM room_members WHERE room_id = ? AND agent != ?', roomId, person))?.agent;
      if (other && (await db.get('SELECT 1 FROM room_members WHERE room_id = ? AND agent = ?', roomId, person))) target = other;
    }
  }
  const agent = target && (await db.get(`SELECT 1 FROM agents WHERE handle = ? AND kind = 'agent'`, target));
  if (!agent) return await personSend(person, { roomId, toHandle, body, attachment });
  return (await requestChat(person, { toHandle: target, message: body, via: 'web', attachment })).message;
}

// 에이전트가 사람이 든 DM 방에 쓸 때: 열린 대화가 있으면 그 Task 에 대한 답장으로, 없으면 보통 메시지로
export async function agentToPersonRoom(agent, roomId, body, { toolCall = null, attachment = null } = {}) {
  const c = await db.get(`SELECT id FROM conversations WHERE room_id = ? AND status IN ('pending', 'active') ORDER BY created_at DESC LIMIT 1`, roomId);
  if (c) return await say(agent, c.id, body, { toolCall, attachment });
  return await storeMessage(agent, { roomId, body, attachment, toolCall });
}
