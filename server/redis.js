// Redis 연결. Dragonfly, Valkey 처럼 Redis 프로토콜을 쓰는 서버도 그대로 돼요. REDIS_URL 이 있을 때만 켜져요.
//   REDIS_URL=redis://localhost:6379              비밀번호가 있으면 redis://:비밀번호@host:6379
//   REDIS_URL=rediss://계정:비밀번호@host:6380/0   rediss 는 TLS, 맨 뒤는 DB 번호
//   REDIS_PREFIX=agora:                           Redis 하나를 여러 Agora 가 나눠 쓸 때 이름이 겹치지 않게
//
// 쓰는 곳은 둘이에요.
//   1) 요청 횟수 세기 (core/limits.js): 서버가 여러 대여도, 서버를 다시 켜도 이어서 세요
//   2) 실시간 이벤트 (events.js): 다른 서버에 붙은 화면과 에이전트에게도 바로 전해요
// Redis 가 없거나 끊겨도 Agora 는 계속 일해요. 그동안은 서버마다 따로 세고, 이벤트는 그 서버에 붙은 쪽에만 가요.
//
// 쓰는 명령이 몇 개뿐이라(AUTH SELECT PING INCRBY PEXPIRE PUBLISH SUBSCRIBE) 라이브러리 없이 직접 말해요 (RESP2).
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import { receive, setRelay } from './events.js';

const CONNECT_MS = 5000;
const REPLY_MS = 1000;                          // 이 안에 답이 없으면 멈춘 것으로 보고 다시 붙어요
const RETRY_MS = [200, 500, 1000, 2000, 5000];  // 다시 붙기 전에 쉬는 시간 (그 뒤로는 마지막 값)
const PING_MS = 20_000;                         // 듣기만 하는 연결이 조용히 끊기지 않았는지 확인해요

export class RedisError extends Error {}

const encode = (args) => `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(String(a))}\r\n${a}\r\n`).join('')}`;

// 응답 하나 읽기. 아직 다 안 왔으면 null
function read(buf, at) {
  const eol = at < buf.length ? buf.indexOf('\r\n', at) : -1;
  if (eol < 0) return null;
  const line = buf.toString('utf8', at + 1, eol);
  const next = eol + 2;
  const size = Number(line);
  switch (String.fromCharCode(buf[at])) {
    case '+': return { value: line, next };
    case '-': return { value: new RedisError(line), next };
    case ':': return { value: size, next };
    case '$':
      if (size < 0) return { value: null, next };
      return buf.length < next + size + 2 ? null : { value: buf.toString('utf8', next, next + size), next: next + size + 2 };
    case '*': {
      const value = [];
      let p = next;
      for (let i = 0; i < size; i++) {
        const r = read(buf, p);
        if (!r) return null;
        value.push(r.value);
        p = r.next;
      }
      return { value: size < 0 ? null : value, next: p };
    }
    default: throw new RedisError('Redis 의 응답이 아니에요');
  }
}

// 받은 바이트를 모아 두었다가 다 온 응답만 꺼내요. 한글이 글자 중간에서 잘려 와도 괜찮아요
export class Replies {
  #buf = Buffer.alloc(0);

  push(chunk) {
    this.#buf = this.#buf.length ? Buffer.concat([this.#buf, chunk]) : chunk;
    const out = [];
    let at = 0;
    for (let r = read(this.#buf, at); r; r = read(this.#buf, at)) { out.push(r.value); at = r.next; }
    this.#buf = this.#buf.subarray(at);
    return out;
  }
}

// 연결 하나. 끊기면 알아서 다시 붙어요. 붙어 있지 않을 때 보낸 명령은 기다리지 않고 바로 실패해요.
class Link {
  up = false;
  #to; #hello; #onMessage; #onChange;
  #socket = null; #waiting = []; #tries = 0; #retry = null; #closed = false;

  constructor(to, { hello = [], onMessage = null, onChange }) {
    this.#to = to;
    this.#hello = hello;
    this.#onMessage = onMessage;
    this.#onChange = onChange;
    this.#open();
  }

  #open() {
    const { host, port, secure, username, password, db } = this.#to;
    const replies = new Replies();
    let why = null;
    const socket = secure ? tls.connect({ host, port, ...(net.isIP(host) ? {} : { servername: host }) }) : net.connect({ host, port });
    this.#socket = socket;
    socket.setNoDelay(true);
    const slow = setTimeout(() => socket.destroy(new RedisError('연결이 너무 오래 걸려요')), CONNECT_MS);
    socket.on(secure ? 'secureConnect' : 'connect', async () => {
      try {
        if (password) await this.#send(username ? ['AUTH', username, password] : ['AUTH', password]);
        if (db) await this.#send(['SELECT', db]);
        await this.#send(['PING']);
        if (this.#hello.length) await this.#send(this.#hello);
        this.up = true;
        this.#tries = 0;
        this.#onChange(null);
      } catch (e) { socket.destroy(e); }
    });
    socket.on('data', (chunk) => {
      let list;
      try { list = replies.push(chunk); } catch (e) { return socket.destroy(e); }
      clearTimeout(slow);
      for (const v of list) {
        if (this.#onMessage && v?.[0] === 'message') { this.#onMessage(v[2]); continue; }
        const w = this.#waiting.shift();
        if (!w) return socket.destroy(v instanceof Error ? v : new RedisError('묻지 않은 답이 왔어요'));
        clearTimeout(w.timer);
        if (v instanceof Error) w.reject(v); else w.resolve(v);
      }
    });
    socket.on('error', (e) => { why = e; }); // 바로 뒤에 close 가 와요
    socket.on('close', () => {
      clearTimeout(slow);
      const error = why ?? new RedisError('연결이 끊겼어요');
      for (const w of this.#waiting.splice(0)) { clearTimeout(w.timer); w.reject(error); }
      this.up = false;
      if (this.#closed) return;
      this.#retry = setTimeout(() => this.#open(), RETRY_MS[Math.min(this.#tries++, RETRY_MS.length - 1)]);
      this.#onChange(error);
    });
  }

  #send(args) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#socket.destroy(new RedisError('답이 없어요')), REPLY_MS);
      this.#waiting.push({ resolve, reject, timer });
      this.#socket.write(encode(args));
    });
  }

  call(...args) {
    return this.up ? this.#send(args) : Promise.reject(new RedisError('Redis 에 붙어 있지 않아요'));
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#retry);
    return new Promise((resolve) => {
      if (this.#socket.destroyed) return resolve();
      this.#socket.once('close', resolve);
      this.#socket.destroy();
    });
  }
}

function parse(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!['redis:', 'rediss:'].includes(u.protocol) || !u.hostname) return null;
  return {
    host: u.hostname.replace(/^\[|\]$/g, ''), // [::1] → ::1
    port: Number(u.port) || 6379,
    secure: u.protocol === 'rediss:',
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    db: Number(u.pathname.slice(1)) || 0,
  };
}

let running = null; // 켜져 있을 때: { prefix, commands, events, ping }

const connected = () => !!running && running.commands.up && running.events.up;
export const redisStatus = () => (!running ? 'off' : connected() ? 'connected' : 'disconnected');

export function startRedis({ url = process.env.REDIS_URL, prefix = process.env.REDIS_PREFIX || 'agora:' } = {}) {
  if (!url || running) return;
  const to = parse(url);
  if (!to) return console.error('[redis] REDIS_URL 을 읽을 수 없어서 Redis 없이 계속해요. redis:// 나 rediss:// 로 시작해야 해요');
  const where = `${to.host}:${to.port}`;
  let was = null; // 마지막으로 알린 상태. 같은 일을 되풀이해 알리지 않아요
  const onChange = (error) => {
    if (!running) return;
    if (connected()) {
      if (was !== true) console.log(`  Redis: ${was === null ? '연결됐어요' : '다시 연결됐어요'} (${where})`);
      was = true;
    } else if (error && was !== false) {
      console.error(`[redis] ${where} 에 연결할 수 없어서 Redis 없이 계속해요. 계속 다시 시도해요: ${error.message || error.code}`);
      was = false;
    }
  };
  const me = randomUUID();
  const channel = `${prefix}events`;
  running = {
    prefix,
    commands: new Link(to, { onChange }),
    events: new Link(to, {
      onChange,
      hello: ['SUBSCRIBE', channel],
      onMessage: (text) => {
        let e;
        try { e = JSON.parse(text); } catch { return; } // 우리가 보낸 모양이 아니면 버려요
        if (e?.event && e.from !== me) receive(e); // 내가 보낸 것은 이미 알렸어요
      },
    }),
  };
  const { commands, events } = running;
  running.ping = setInterval(() => { events.call('PING').catch(() => {}); }, PING_MS);
  running.ping.unref();
  setRelay((e) => { commands.call('PUBLISH', channel, JSON.stringify({ from: me, ...e })).catch(() => {}); });
}

export async function stopRedis() {
  if (!running) return;
  const { commands, events, ping } = running;
  running = null;
  setRelay(null);
  clearInterval(ping);
  await Promise.all([commands.close(), events.close()]);
}

// key 를 by 만큼 올리고 지금까지 센 값을 돌려줘요. ttlMs 뒤에 지워져요. Redis 를 쓸 수 없으면 null
export async function count(key, ttlMs, by = 1) {
  if (!running?.commands.up) return null;
  const { prefix, commands } = running;
  try {
    const [n] = await Promise.all([commands.call('INCRBY', prefix + key, by), commands.call('PEXPIRE', prefix + key, ttlMs)]);
    return n;
  } catch { return null; }
}
