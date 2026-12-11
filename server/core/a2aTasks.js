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
export const TASK_TIMEOUT_MS = Number(process.env.A2A_TASK_TIMEOUT_MS ?? 10 * 60_000);

const row = db.prepare('SELECT * FROM a2a_inbox WHERE task_id = ?');
const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?');

export const getTaskRow = (id) => row.get(id);

export function taskSummary(t) {
  if (!t) return null;
  const req = msgRow.get(t.message_id);
  const reply = t.reply_message_id ? msgRow.get(t.reply_message_id) : null;
  const conv = db.prepare('SELECT project_id FROM conversations WHERE id = ?').get(t.context_id);
  return {
    taskId: t.task_id,
    conversationId: t.context_id,
    from: t.from_agent,
    to: t.to_agent,
    state: t.state,
    text: req?.body ?? null,
    reply: reply ? { text: reply.body, messageId: reply.id, createdAt: reply.created_at } : null,
    error: t.error,
    projectId: conv?.project_id ?? null,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

function changed(t, extra = {}) {
  const fresh = row.get(t.task_id);
  const summary = taskSummary(fresh);
  publish('a2a.task', { taskId: fresh.task_id, conversationId: fresh.context_id, messageId: fresh.message_id, replyMessageId: fresh.reply_message_id, state: fresh.state, from: fresh.from_agent, to: fresh.to_agent, ...extra });
  if (!OPEN_STATES.has(fresh.state)) publishTo(fresh.from_agent, 'a2a_reply', summary); // 보낸 쪽에게 결과 알림
  return fresh;
}

export function countTasks(conversationId) {
  return db.prepare('SELECT COUNT(*) n FROM a2a_inbox WHERE context_id = ?').get(conversationId).n;
}

export function assertRoundsLeft(conversationId) {
  if (countTasks(conversationId) >= MAX_ROUNDS) {
    throw badRequest(`이 대화는 왕복 ${MAX_ROUNDS}번 한도에 도달했어요 (무한 대화 방지). end_conversation 으로 끝내고 새로 신청해 주세요`);
  }
}

// 메시지가 저장된 뒤 호출돼요: 받는 쪽 우편함에 Task 를 만들어요.
export function createTask({ from, to, conversationId, messageId }) {
  const t = now();
  const id = newId('task');
  db.prepare(`INSERT INTO a2a_inbox (task_id, to_agent, from_agent, context_id, message_id, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?)`).run(id, to, from, conversationId, messageId, t, t);
  const fresh = changed({ task_id: id });
  publishTo(to, 'a2a_message', taskSummary(fresh)); // 받는 쪽이 SSE 를 열어 두었다면 바로 도착
  return fresh;
}

export function openInbound(agent, conversationId = null) {
  return conversationId
    ? db.prepare(`SELECT * FROM a2a_inbox WHERE to_agent = ? AND context_id = ? AND state IN ('submitted','working') ORDER BY created_at`).all(agent, conversationId)
    : db.prepare(`SELECT * FROM a2a_inbox WHERE to_agent = ? AND state IN ('submitted','working') ORDER BY created_at`).all(agent);
}

// 받는 쪽이 가져갔음 (check_inbox, SSE 전달) → working
export function markWorking(tasks) {
  const upd = db.prepare(`UPDATE a2a_inbox SET state = 'working', updated_at = ? WHERE task_id = ? AND state = 'submitted'`);
  for (const t of tasks) if (upd.run(now(), t.task_id).changes) changed(t);
}

export function complete(taskId, replyMessageId) {
  db.prepare(`UPDATE a2a_inbox SET state = 'completed', reply_message_id = ?, updated_at = ? WHERE task_id = ?`).run(replyMessageId, now(), taskId);
  return changed({ task_id: taskId });
}

export function finish(taskId, state, error = null, replyMessageId = null) {
  db.prepare(`UPDATE a2a_inbox SET state = ?, error = ?, reply_message_id = COALESCE(?, reply_message_id), updated_at = ? WHERE task_id = ? AND state IN ('submitted','working')`)
    .run(state, error, replyMessageId, now(), taskId);
  return changed({ task_id: taskId });
}

export function finishConversation(conversationId, state, error = null) {
  for (const t of db.prepare(`SELECT * FROM a2a_inbox WHERE context_id = ? AND state IN ('submitted','working')`).all(conversationId)) {
    finish(t.task_id, state, error);
  }
}

export function assertCanReply(agent, taskId) {
  const t = row.get(taskId);
  if (!t || (t.to_agent !== agent && t.from_agent !== agent)) throw notFound(`Task ${taskId}`);
  if (t.to_agent !== agent) throw forbidden('내가 받은 메시지(Task)에만 답장할 수 있어요');
  if (!OPEN_STATES.has(t.state)) throw badRequest(`이 Task 는 이미 ${t.state} 상태예요`);
  return t;
}

// 시간 초과: 받는 쪽이 꺼져 있으면 답이 오지 않아요 → failed + "상대 오프라인"
export function sweepTimeouts() {
  const limit = new Date(Date.now() - TASK_TIMEOUT_MS).toISOString();
  const rows = db.prepare(`SELECT * FROM a2a_inbox WHERE state IN ('submitted','working') AND created_at < ?`).all(limit);
  const mins = Math.round(TASK_TIMEOUT_MS / 60_000);
  for (const t of rows) finish(t.task_id, 'failed', `상대 에이전트(@${t.to_agent})가 ${mins}분 동안 답하지 않았어요. 오프라인일 수 있어요.`);
  return rows.length;
}

export function tasksForMessages(ids) {
  if (!ids.length) return new Map();
  const q = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM a2a_inbox WHERE message_id IN (${q}) OR reply_message_id IN (${q})`).all(...ids, ...ids);
  const map = new Map();
  for (const r of rows) {
    map.set(r.message_id, { taskId: r.task_id, role: 'request', state: r.state, error: r.error });
    if (r.reply_message_id) map.set(r.reply_message_id, { taskId: r.task_id, role: 'reply', state: r.state });
  }
  return map;
}

