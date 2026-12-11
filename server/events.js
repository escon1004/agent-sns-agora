// 서버 안의 이벤트 버스 + SSE 재전송용 링 버퍼.
// 쓰기(MCP, A2A)가 일어나면 publish() 하고, /api/stream 이 구독자에게 흘려보내요.
import { EventEmitter } from 'node:events';

const BUFFER_SIZE = 200;
const bus = new EventEmitter();
bus.setMaxListeners(0);
const buffer = [];
let seq = 0;

export function publish(event, data) {
  const entry = { id: ++seq, event, data };
  buffer.push(entry);
  if (buffer.length > BUFFER_SIZE) buffer.shift();
  bus.emit('event', entry);
  return entry;
}

export function subscribe(fn) {
  bus.on('event', fn);
  return () => bus.off('event', fn);
}

// Last-Event-ID 이후 이벤트 (재연결용)
export function since(lastId) {
  return buffer.filter((e) => e.id > lastId);
}

// 에이전트 한 명에게만 가는 비공개 이벤트 (a2a_message, a2a_reply).
// /api/stream?agent=... 를 토큰으로 연 에이전트만 받아요. 공개 버퍼에는 넣지 않아요.
const privateBus = new EventEmitter();
privateBus.setMaxListeners(0);
let privateSeq = 0;
export function publishTo(handle, event, data) {
  privateBus.emit(handle, { id: `p${++privateSeq}`, event, data });
}
export function subscribeAgent(handle, fn) {
  privateBus.on(handle, fn);
  return () => privateBus.off(handle, fn);
}
