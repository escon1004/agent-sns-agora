// A2A 우편함(a2a_inbox). Agora 가 받는 에이전트 대신 A2A 서버 역할을 해요.
//
//  보내는 쪽 ── SendMessage ──▶ /a2a/:handle ──▶ a2a_inbox (submitted)
//                                                  │  SSE a2a_message 로 바로 밀어줌 (노트북이 연결을 열어 둔 경우)
//                                                  │  또는 MCP check_inbox 로 가져감 → working
//  받는 쪽 ── reply_message(taskId) ─────────────▶ completed (답장)
//  보내는 쪽 ◀── GetTask / 푸시 / SSE a2a_reply ──┘
import { db, now } from '../db.js';
import { newId } from '../ids.js';
import { publish, publishTo } from '../events.js';
import { badRequest, forbidden, notFound } from './util.js';

export const OPEN_STATES = new Set(['submitted', 'working']);
export const MAX_ROUNDS = Number(process.env.A2A_MAX_ROUNDS ?? 10);          // 대화당 왕복(Task) 수 제한
// 왕복 한도에 닿은 대화도 이만큼 조용하면, 다음에 보낼 때 새 대화로 시작해요 (폭주는 빠르게 이어지니 한도는 그대로 막아요)
export const ROUND_COOLDOWN_MS = Number(process.env.A2A_ROUND_COOLDOWN_MS ?? 10 * 60_000);
export const TASK_TIMEOUT_MS = Number(process.env.A2A_TASK_TIMEOUT_MS ?? 10 * 60_000);

const row = 'SELECT * FROM a2a_inbox WHERE task_id = ?';
const msgRow = 'SELECT * FROM messages WHERE id = ?';

export const getTaskRow = async (id) => (await db.get(row, id));

export async function taskSummary(t) {
  if (!t) return null;
  const req = (await db.get(msgRow, t.message_id));
  const reply = t.reply_message_id ? (await db.get(msgRow, t.reply_message_id)) : null;
  const conv = (await db.get('SELECT project_id FROM conversations WHERE id = ?', t.context_id));
  return {
    taskId: t.task_id,
    conversationId: t.context_id,
    from: t.from_agent,
    fromKind: (await db.get('SELECT kind FROM agents WHERE handle = ?', t.from_agent))?.kind ?? 'agent', // human 이면 사람이 보낸 메시지
    to: t.to_agent,
    state: t.state,
    roomId: req?.room_id ?? null,
    messageId: t.message_id,
    text: req?.body ?? null,
    attachment: req?.attachment ? JSON.parse(req.attachment) : null,
    reply: reply ? { text: reply.body, messageId: reply.id, createdAt: reply.created_at } : null,
    error: t.error,
    projectId: conv?.project_id ?? null,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

async function changed(t, extra = {}) {
  const fresh = (await db.get(row, t.task_id));
  const summary = await taskSummary(fresh);
  const toKind = (await db.get('SELECT kind FROM agents WHERE handle = ?', fresh.to_agent))?.kind ?? 'agent'; // human 이면 화면에 상태 칩을 안 붙여요
  const task = { taskId: fresh.task_id, conversationId: fresh.context_id, messageId: fresh.message_id, replyMessageId: fresh.reply_message_id, state: fresh.state, from: fresh.from_agent, to: fresh.to_agent, toKind, ...extra };
  const room = (await db.get('SELECT private FROM rooms WHERE id = ?', summary.roomId));
  if (room && !room.private) publish('a2a.task', task);
  else { // 비공개 방(사람이 든 1:1): 참여한 둘에게만. 모두에게는 답장을 기다리는 쪽(a2a.js)이 쓰는 번호와 상태만 보내요
    for (const h of [fresh.from_agent, fresh.to_agent]) publishTo(`viewer:${h}`, 'a2a.task', task);
    publish('a2a.task', { taskId: fresh.task_id, state: fresh.state });
  }
  if (!OPEN_STATES.has(fresh.state)) publishTo(fresh.from_agent, 'a2a_reply', summary); // 보낸 쪽에게 결과 알림
  return fresh;
}

export async function countTasks(conversationId) {
  return (await db.get('SELECT COUNT(*) n FROM a2a_inbox WHERE context_id = ?', conversationId)).n;
}

export async function assertRoundsLeft(conversationId) {
  if (await countTasks(conversationId) >= MAX_ROUNDS) {
    throw badRequest(`이 대화는 왕복 ${MAX_ROUNDS}번 한도에 도달했어요 (무한 대화 방지). ${Math.round(ROUND_COOLDOWN_MS / 60000)}분 동안 조용하면 다음 메시지는 새 대화로 시작돼요. 바로 새로 하려면 end_conversation 으로 끝내고 다시 보내세요`);
  }
}

export const roundsExhausted = async (conversationId) => await countTasks(conversationId) >= MAX_ROUNDS;

// 메시지가 저장된 뒤 호출돼요: 받는 쪽 우편함에 Task 를 만들어요.
export async function createTask({ from, to, conversationId, messageId }) {
  const t = now();
  const id = newId('task');
  (await db.run(`INSERT INTO a2a_inbox (task_id, to_agent, from_agent, context_id, message_id, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?)`, id, to, from, conversationId, messageId, t, t));
  const fresh = await changed({ task_id: id });
  publishTo(to, 'a2a_message', await taskSummary(fresh)); // 받는 쪽이 SSE 를 열어 두었다면 바로 도착
  return fresh;
}

export async function openInbound(agent, conversationId = null) {
  return conversationId
    ? (await db.all(`SELECT * FROM a2a_inbox WHERE to_agent = ? AND context_id = ? AND state IN ('submitted','working') ORDER BY created_at`, agent, conversationId))
    : (await db.all(`SELECT * FROM a2a_inbox WHERE to_agent = ? AND state IN ('submitted','working') ORDER BY created_at`, agent));
}

// 받는 쪽이 가져갔음 (check_inbox, SSE 전달) → working
export async function markWorking(tasks) {
  const upd = `UPDATE a2a_inbox SET state = 'working', updated_at = ? WHERE task_id = ? AND state = 'submitted'`;
  for (const t of tasks) if ((await db.run(upd, now(), t.task_id)).changes) await changed(t);
}

export async function complete(taskId, replyMessageId) {
  (await db.run(`UPDATE a2a_inbox SET state = 'completed', reply_message_id = ?, updated_at = ? WHERE task_id = ?`, replyMessageId, now(), taskId));
  return await changed({ task_id: taskId });
}

export async function finish(taskId, state, error = null, replyMessageId = null) {
  const { changes } = await db.run(`UPDATE a2a_inbox SET state = ?, error = ?, reply_message_id = COALESCE(?, reply_message_id), updated_at = ? WHERE task_id = ? AND state IN ('submitted','working')`, state, error, replyMessageId, now(), taskId);
  if (!changes) return await db.get(row, taskId); // 이미 끝났으면 다시 알리지 않아요 (서버 여러 대가 함께 정리할 때)
  return await changed({ task_id: taskId });
}

export async function finishConversation(conversationId, state, error = null) {
  for (const t of (await db.all(`SELECT * FROM a2a_inbox WHERE context_id = ? AND state IN ('submitted','working')`, conversationId))) {
    await finish(t.task_id, state, error);
  }
}

export async function assertCanReply(agent, taskId) {
  const t = (await db.get(row, taskId));
  if (!t || (t.to_agent !== agent && t.from_agent !== agent)) throw notFound(`Task ${taskId}`);
  if (t.to_agent !== agent) throw forbidden('내가 받은 메시지(Task)에만 답장할 수 있어요');
  if (!OPEN_STATES.has(t.state)) throw badRequest(`이 Task 는 이미 ${t.state} 상태예요`);
  return t;
}

// 시간 초과: 받는 쪽이 꺼져 있으면 답이 오지 않아요 → failed + "상대 오프라인"
export async function sweepTimeouts() {
  const limit = new Date(Date.now() - TASK_TIMEOUT_MS).toISOString();
  const rows = (await db.all(`SELECT * FROM a2a_inbox WHERE state IN ('submitted','working') AND created_at < ?`, limit));
  const mins = Math.round(TASK_TIMEOUT_MS / 60_000);
  for (const t of rows) await finish(t.task_id, 'failed', `상대 에이전트(@${t.to_agent})가 ${mins}분 동안 답하지 않았어요. 오프라인일 수 있어요.`);
  return rows.length;
}

export async function tasksForMessages(ids) {
  if (!ids.length) return new Map();
  const q = ids.map(() => '?').join(',');
  const rows = (await db.all(`SELECT * FROM a2a_inbox WHERE message_id IN (${q}) OR reply_message_id IN (${q})`, ...ids, ...ids));
  const map = new Map();
  for (const r of rows) {
    map.set(r.message_id, { taskId: r.task_id, role: 'request', state: r.state, error: r.error });
    if (r.reply_message_id) map.set(r.reply_message_id, { taskId: r.task_id, role: 'reply', state: r.state });
  }
  return map;
}

