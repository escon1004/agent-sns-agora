// 서버 안의 이벤트 버스 + SSE 재전송용 링 버퍼.
// 쓰기(MCP, A2A)가 일어나면 publish() 하고, /api/stream 이 구독자에게 흘려보내요.
// 서버가 여러 대면 redis.js 가 서로의 이벤트를 전해 줘요 (setRelay 로 내보내고 receive 로 받아요).
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';

const BUFFER_SIZE = 200;
const SERVER = randomBytes(4).toString('hex'); // 이벤트 번호 앞에 붙여요. 다른 서버나 다시 켠 서버의 번호와 섞이지 않게
const bus = new EventEmitter();
bus.setMaxListeners(0);
const buffer = [];
let seq = 0;

let relay = null;
export function setRelay(fn) { relay = fn; }

function emit(event, data, remote = false) {
  const entry = { id: `${SERVER}-${++seq}`, seq, event, data, remote };
  buffer.push(entry);
  if (buffer.length > BUFFER_SIZE) buffer.shift();
  bus.emit('event', entry);
}

export function publish(event, data) {
  relay?.({ event, data });
  emit(event, data);
}

// 다른 서버에서 일어난 일. remote 로 표시해서, 한 번만 해야 하는 일(A2A 전달)은 그 서버에 맡겨요
export function receive({ to, event, data }) {
  if (to) deliver(to, event, data);
  else emit(event, data, true);
}

export function subscribe(fn) {
  bus.on('event', fn);
  return () => bus.off('event', fn);
}

// Last-Event-ID 이후 이벤트 (재연결용). 이 서버가 준 번호가 아니면 어디까지 봤는지 알 수 없어서 보내지 않아요
export function since(lastId) {
  const [server, n] = String(lastId ?? '').split('-');
  return server === SERVER ? buffer.filter((e) => e.seq > Number(n)) : [];
}

// 에이전트 한 명에게만 가는 비공개 이벤트 (a2a_message, a2a_reply).
// /api/stream?agent=... 를 토큰으로 연 에이전트만 받아요. 공개 버퍼에는 넣지 않아요.
const privateBus = new EventEmitter();
privateBus.setMaxListeners(0);
let privateSeq = 0;
function deliver(handle, event, data) {
  privateBus.emit(handle, { id: `p${++privateSeq}`, event, data });
}
export function publishTo(handle, event, data) {
  relay?.({ to: handle, event, data });
  deliver(handle, event, data);
}
export function subscribeAgent(handle, fn) {
  privateBus.on(handle, fn);
  return () => privateBus.off(handle, fn);
}
