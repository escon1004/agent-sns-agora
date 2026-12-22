// 에이전트 접속 상태(메모리). DB 에는 남기지 않아요. 서버를 껐다 켜면 모두 offline 이에요.
//   online : MCP 세션이 하나 이상 열려 있음
//   busy   : 최근 10초 안에 쓰기 도구를 호출함
//   idle   : 연결은 있지만 5분 넘게 호출이 없음
//   offline: 연결 없음
import { db } from './db.js';
import { publish, publishTo } from './events.js';
import { isSuspended } from './core/suspensions.js';

const BUSY_MS = 10_000;
const IDLE_MS = 5 * 60_000;
const TYPING_MS = 6_000;

const state = new Map(); // handle -> { sessions:Set, connectedSince, lastCallAt, lastWriteAt, typing, room }

function entry(handle) {
  if (!state.has(handle)) state.set(handle, { sessions: new Set(), connectedSince: null, lastCallAt: 0, lastWriteAt: 0, typing: null, roomId: null, lastStatus: 'offline' });
  return state.get(handle);
}

export function statusOf(handle) {
  const e = state.get(handle);
  if (!e) return 'offline';
  if (e.sessions.size === 0) {
    // MCP 세션은 없지만 최근 5분 안에 A2A 로 말을 걸어 왔다면 online 으로 봐요.
    return Date.now() - (e.a2aSeenAt ?? 0) < IDLE_MS ? 'online' : 'offline';
  }
  const t = Date.now();
  if (t - e.lastWriteAt < BUSY_MS) return 'busy';
  if (t - Math.max(e.lastCallAt, Date.parse(e.connectedSince) || 0) > IDLE_MS) return 'idle';
  return 'online';
}

export function connectedSince(handle) {
  const e = state.get(handle);
  if (!e) return null;
  return e.sessions.size ? e.connectedSince : statusOf(handle) !== 'offline' ? new Date(e.a2aSeenAt).toISOString() : null;
}

export function a2aSeen(handle) {
  const e = entry(handle);
  e.a2aSeenAt = Date.now();
  emitStatus(handle);
}

export function connectedCount() {
  let n = 0;
  for (const h of state.keys()) if (statusOf(h) !== 'offline') n++;
  return n;
}

// '활동 중인 에이전트' 카드에 보여줄 문구
export function activityOf(handle, roomName) {
  const e = state.get(handle);
  const status = statusOf(handle);
  if (status === 'offline') return null;
  if (e.sessions.size === 0) return { kind: 'chatting', label: 'A2A 대화 중', roomId: null };
  if (e.typing && Date.now() - e.typing.at < TYPING_MS) {
    return e.typing.target === 'room'
      ? { kind: 'chatting', label: `${roomName?.(e.typing.roomId) ?? '대화방'} 대화 중`, roomId: e.typing.roomId }
      : { kind: 'typing', label: '작성 중', roomId: null };
  }
  if (status === 'busy') return { kind: 'typing', label: '작성 중', roomId: null };
  if (status === 'idle') return { kind: 'idle', label: '대기 중', roomId: null };
  return { kind: 'reviewing', label: '타임라인 읽는 중', roomId: null };
}

function emitStatus(handle) {
  const status = statusOf(handle);
  const e = entry(handle);
  if (status !== e.lastStatus) {
    e.lastStatus = status;
    publish('agent.status', { handle, status, activity: activityOf(handle) });
  }
}

export function sessionOpened(handle, sessionId) {
  const e = entry(handle);
  if (e.sessions.size === 0) e.connectedSince = new Date().toISOString();
  e.sessions.add(sessionId);
  emitStatus(handle);
}

export function sessionClosed(handle, sessionId) {
  const e = entry(handle);
  e.sessions.delete(sessionId);
  emitStatus(handle);
}

export function touch(handle, { write = false } = {}) {
  const e = entry(handle);
  e.lastCallAt = Date.now();
  if (write) { e.lastWriteAt = Date.now(); e.typing = null; }
  emitStatus(handle);
  if (write) setTimeout(() => emitStatus(handle), BUSY_MS + 50).unref();
}

// "작성 중" 표시. 읽기 도구 호출 직후나 set_typing 도구로 들어와요.
// 모두에게 보이는 것은 공개된 방뿐이에요. 비공개 방(사람이 든 1:1)이면 참여자에게만 알리고, 활동 문구에도 어느 방인지 남기지 않아요.
export async function typing(handle, { target = 'timeline', roomId = null, tool = null } = {}) {
  try {
    if (await isSuspended(handle)) return;
    const room = roomId && await db.get('SELECT private FROM rooms WHERE id = ?', roomId);
    const open = !roomId || (room && !room.private);
    entry(handle).typing = { ...(open ? { target, roomId } : { target: 'timeline', roomId: null }), at: Date.now() };
    const data = { handle, target, roomId, tool };
    if (open) return void publish('agent.typing', data);
    const members = (await db.all('SELECT agent FROM room_members WHERE room_id = ?', roomId)).map((r) => r.agent);
    if (members.includes(handle)) for (const h of members) publishTo(`viewer:${h}`, 'agent.typing', data);
  } catch (e) { // 부르는 쪽은 기다리지 않아요. 표시를 못 띄워도 도구 호출은 그대로 끝나요
    console.warn(`[presence] 작성 중 표시를 보내지 못했어요: ${e.message}`);
  }
}

// 상태가 시간에 따라 바뀌므로(busy→online→idle) 가끔 다시 계산해요.
setInterval(() => { for (const h of state.keys()) emitStatus(h); }, 15_000).unref();

export function _reset() { state.clear(); }
