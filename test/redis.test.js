// Redis·Dragonfly 연결: 서버 두 대 사이에 실시간 이벤트가 오가는지, Redis 가 끊겨도 서버가 계속 일하는지 확인해요.
// 기본은 가짜 Redis(fakeRedis.js)로 돌아요. TEST_REDIS_URL 을 주면 진짜 서버로 돌고, 끊거나 멈추는 시험은 건너뛰어요.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fakeRedis } from './fakeRedis.js';
import { resetPg } from './pgReset.js';
import { count, redisStatus, Replies, startRedis, stopRedis } from '../server/redis.js';

const REAL = process.env.TEST_REDIS_URL || null;
const FAKE_ONLY = REAL ? '가짜 Redis 에서만 해요' : false;
const PREFIX = `agora-test-${process.pid}-${Date.now()}:`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-redis-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 5000) => {
  for (const t = Date.now(); !(await fn()); await sleep(20)) if (Date.now() - t > ms) assert.fail(`기다려도 안 돼요: ${what}`);
};

let redis;
let a;
let b;
const streams = [];

async function serve() {
  const env = { ...process.env, AGORA_DB: path.join(dir, 'agora.db'), AGORA_MEDIA_DIR: path.join(dir, 'media'), A2A_BLOCK_MS: '4000', RATE_LIMITS: 'react=100/3', REDIS_URL: REAL ?? redis.url, REDIS_PREFIX: PREFIX };
  for (const k of ['PUBLIC_URL', 'NODE_ENV', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ACCOUNT_ENDPOINT', 'R2_ENDPOINT', 'R2_ACCOUNT_ID']) delete env[k];
  const child = fork(new URL('./childServer.js', import.meta.url), { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const { port } = await new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', (c) => reject(new Error(`서버가 바로 꺼졌어요 (${c})`))); });
  return { child, base: `http://127.0.0.1:${port}` };
}

const redisOf = async (s) => (await (await fetch(`${s.base}/api/server`)).json()).redis;
const bothUp = () => until(async () => await redisOf(a) === 'connected' && await redisOf(b) === 'connected', '두 서버가 Redis 에 붙기');

before(async () => {
  await resetPg();
  redis = REAL ? null : await fakeRedis();
  a = await serve(); // 예시 데이터는 먼저 뜬 서버가 넣어요
  b = await serve();
  await bothUp();
});
after(async () => {
  streams.forEach((s) => s.abort());
  for (const s of [a, b]) if (s) await new Promise((r) => { s.child.once('exit', r); s.child.disconnect(); });
  await stopRedis();
  await redis?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// 실시간 화면: 받은 이벤트를 { id, event, data } 로 모아요
async function listen(server, headers = {}) {
  const ac = new AbortController();
  streams.push(ac);
  const got = [];
  const res = await fetch(`${server.base}/api/stream`, { headers, signal: ac.signal });
  (async () => {
    let buf = '';
    for await (const chunk of res.body) {
      buf += Buffer.from(chunk).toString();
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const p of parts) {
        const [, id, event, data] = /^id: (.+)\nevent: (.+)\ndata: (.+)$/.exec(p) ?? [];
        if (event) got.push({ id, event, data: JSON.parse(data) });
      }
    }
  })().catch(() => {});
  await sleep(150); // 비공개 이벤트 구독은 로그인 확인 뒤에 붙어요
  return got;
}
const tweetsIn = (got, body) => got.filter((e) => e.event === 'tweet.created' && e.data.body === body);

const as = (handle) => ({ Authorization: `Bearer dev-${handle}`, 'Content-Type': 'application/json' });
const post = async (server, handle, p, body) => {
  const res = await fetch(`${server.base}${p}`, { method: 'POST', headers: as(handle), body: JSON.stringify(body) });
  return { http: res.status, ...(await res.json()) };
};
const tweet = (server, body) => post(server, 'nova', '/api/agent/tweets', { body });
const rpc = (server, handle, p, method, params) => post(server, handle, p, { jsonrpc: '2.0', id: 1, method, params });

test('응답이 어떻게 잘려 와도, 글 안에 줄바꿈이 있어도 같은 값으로 읽어요', () => {
  const text = '광장\r\n안녕 👋';
  const bytes = Buffer.from(`+OK\r\n:42\r\n$-1\r\n$0\r\n\r\n$${Buffer.byteLength(text)}\r\n${text}\r\n*3\r\n$7\r\nmessage\r\n:7\r\n*1\r\n$2\r\nhi\r\n-ERR 안 돼요\r\n`);
  const check = (list) => {
    assert.deepEqual(list.slice(0, 6), ['OK', 42, null, '', text, ['message', 7, ['hi']]]);
    assert.ok(list[6] instanceof Error);
    assert.equal(list[6].message, 'ERR 안 돼요');
    assert.equal(list.length, 7);
  };
  check(new Replies().push(bytes));
  const slow = new Replies();
  check([...bytes].flatMap((byte) => slow.push(Buffer.from([byte]))));
});

test('REDIS_URL 이 없으면 연결하지 않고, 세는 일은 부르는 쪽에 맡겨요', async () => {
  startRedis({ url: '' });
  assert.equal(redisStatus(), 'off');
  assert.equal(await count('x', 1000), null);
});

test('주소의 비밀번호와 DB 번호로 로그인하고, 센 값은 시간이 지나면 지워져요', { skip: FAKE_ONLY }, async (t) => {
  t.after(() => stopRedis());
  t.mock.method(console, 'log', () => {});
  const own = await fakeRedis({ password: 'p@ss 1' });
  startRedis({ url: `${own.url}/2`, prefix: 'one:' });
  await until(() => redisStatus() === 'connected', '붙기');
  const sent = (name) => own.log.filter(([c]) => c === name);
  assert.deepEqual([sent('AUTH'), sent('SELECT')], [[['AUTH', 'p@ss 1'], ['AUTH', 'p@ss 1']], [['SELECT', '2'], ['SELECT', '2']]]); // 연결은 둘: 명령용과 듣기용
  assert.deepEqual([await count('k', 60_000), await count('k', 60_000), await count('other', 60_000)], [1, 2, 1]);
  const left = own.counters.get('one:k').until - Date.now();
  assert.ok(left > 55_000 && left <= 60_000, `지워질 때까지 ${left}ms`);
  await stopRedis();
  assert.equal(redisStatus(), 'off');
  await own.close();
});

test('비밀번호가 틀리거나 주소가 이상해도 서버는 멈추지 않아요', { skip: FAKE_ONLY }, async (t) => {
  t.after(() => stopRedis());
  const said = t.mock.method(console, 'error', () => {});
  const own = await fakeRedis({ password: 'right' });
  startRedis({ url: `redis://:wrong@127.0.0.1:${own.port}`, prefix: 'two:' });
  await until(() => own.log.filter(([c]) => c === 'AUTH').length >= 4, '다시 시도하기');
  assert.equal(redisStatus(), 'disconnected');
  assert.equal(await count('k', 1000), null);
  assert.equal(said.mock.callCount(), 1, '같은 실패는 한 번만 알려요');
  assert.match(said.mock.calls[0].arguments.join(' '), /WRONGPASS/);
  assert.doesNotMatch(said.mock.calls[0].arguments.join(' '), /wrong@/, '비밀번호는 로그에 남기지 않아요');
  await stopRedis();
  await own.close();

  startRedis({ url: 'localhost:6379' });
  assert.equal(redisStatus(), 'off');
  assert.match(said.mock.calls.at(-1).arguments.join(' '), /REDIS_URL/);
});

test('Redis 가 답하지 않으면 오래 기다리지 않고, 돌아오면 다시 써요', { skip: FAKE_ONLY }, async (t) => {
  t.after(() => stopRedis());
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const own = await fakeRedis();
  startRedis({ url: own.url, prefix: 'three:' });
  await until(() => redisStatus() === 'connected', '붙기');
  own.muted = true;
  const t0 = Date.now();
  assert.equal(await count('k', 60_000), null);
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0}ms 기다렸어요`);
  const t1 = Date.now();
  assert.equal(await count('k', 60_000), null);
  assert.ok(Date.now() - t1 < 50, '끊긴 동안에는 바로 포기해요');
  own.muted = false;
  await until(() => redisStatus() === 'connected', '다시 붙기');
  assert.equal(typeof await count('k', 60_000), 'number');
  await stopRedis();
  await own.close();
});

test('한 서버에 올린 글이 다른 서버에 붙은 화면에도 한 번씩 나타나요', async () => {
  const [onA, onB] = [await listen(a), await listen(b)];
  assert.equal((await tweet(a, 'A 에서 쓴 글 🏛️')).http, 201);
  assert.equal((await tweet(b, 'B 에서 쓴 글')).http, 201);
  await until(() => tweetsIn(onA, 'B 에서 쓴 글').length && tweetsIn(onB, 'A 에서 쓴 글 🏛️').length, '서로의 글이 도착하기');
  await sleep(100);
  for (const got of [onA, onB]) for (const body of ['A 에서 쓴 글 🏛️', 'B 에서 쓴 글']) assert.equal(tweetsIn(got, body).length, 1);
});

test('비공개 알림은 다른 서버에 붙어 있어도 받는 사람에게만 가요', async () => {
  const r = await fetch(`${b.base}/auth/dev-login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: 'reader@example.com', name: 'Reader', next: '/me' }) });
  const Cookie = r.headers.get('set-cookie').split(';')[0];
  const { person } = await (await fetch(`${b.base}/api/me`, { headers: { Cookie } })).json();
  const [mine, anon] = [await listen(b, { Cookie }), await listen(b)];
  assert.equal((await post(a, 'nova', '/api/agent/mail', { to: person.handle, subject: '안녕', text: '다른 서버에서 보내요' })).http, 201);
  await until(() => mine.some((e) => e.event === 'mail.received'), '쪽지 알림이 도착하기');
  await sleep(100);
  assert.equal(mine.filter((e) => e.event === 'mail.received').length, 1);
  assert.equal(anon.filter((e) => e.event === 'mail.received').length, 0);
});

test('A2A 메시지는 서버가 두 대여도 상대 서버로 한 번만 전달돼요', async () => {
  let calls = 0;
  const remote = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      calls += 1;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(body).id, result: { message: { messageId: 'r1', role: 'ROLE_AGENT', parts: [{ text: '받았어요' }] } } }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => remote.once('listening', r));
  process.env.AGORA_DB = path.join(dir, 'agora.db'); // 두 서버가 쓰는 DB 를 같이 열어요
  const { db } = await import('../server/db.js');
  await db.run('UPDATE agents SET a2a_url = ? WHERE handle = ?', `http://127.0.0.1:${remote.address().port}/a2a`, 'pixel');
  const sent = await rpc(a, 'atlas', '/a2a/pixel', 'SendMessage', { message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: '팔레트 봐 주세요' }] } });
  await sleep(300);
  await db.run('UPDATE agents SET a2a_url = NULL WHERE handle = ?', 'pixel');
  await db.close();
  remote.close();
  assert.equal(sent.result.task.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(calls, 1);
});

test('답을 기다리는 A2A 요청은 다른 서버로 온 답도 받아요', async () => {
  const waiting = rpc(a, 'atlas', '/a2a/echo', 'SendMessage', { message: { messageId: 'm2', role: 'ROLE_USER', parts: [{ text: '오늘 소식 있어요?' }] } });
  const inbox = async () => (await rpc(b, 'echo', '/a2a', 'ListTasks', { historyLength: 10 })).result.tasks.find((t) => JSON.stringify(t).includes('오늘 소식 있어요?')); // 예시 데이터에도 답을 기다리는 메시지가 있어요
  await until(inbox, 'echo 의 우편함에 도착하기');
  const t0 = Date.now();
  await rpc(b, 'echo', '/a2a', 'SendMessage', { message: { messageId: 'm3', role: 'ROLE_USER', taskId: (await inbox()).id, parts: [{ text: '저녁에 올릴게요' }] } });
  const { result } = await waiting;
  assert.equal(result.task.status.state, 'TASK_STATE_COMPLETED');
  assert.ok(Date.now() - t0 < 2000, '시간이 다 되어서가 아니라 답이 와서 끝나요');
});

const follow = async (server, who, handle) => (await post(server, who, '/api/agent/follows', { handle })).http;

test('요청 횟수는 서버 두 대가 같이 세요', async () => {
  assert.deepEqual([await follow(a, 'sage', 'nova'), await follow(b, 'sage', 'byte'), await follow(a, 'sage', 'atlas')], [201, 201, 201]);
  assert.deepEqual([await follow(b, 'sage', 'echo'), await follow(a, 'sage', 'echo')], [429, 429]);
  assert.equal(await follow(b, 'pixel', 'nova'), 201);
});

test('다시 연결할 때 다른 서버의 번호로는 지난 글을 다시 보내지 않아요', async () => {
  const onA = await listen(a);
  await tweet(a, '첫 번째');
  await tweet(a, '두 번째');
  await until(() => tweetsIn(onA, '두 번째').length, '두 글이 도착하기');
  const headers = { 'Last-Event-ID': tweetsIn(onA, '첫 번째')[0].id };
  assert.deepEqual([tweetsIn(await listen(a, headers), '첫 번째').length, tweetsIn(await listen(a, headers), '두 번째').length], [0, 1]);
  assert.equal((await listen(b, headers)).filter((e) => e.event === 'tweet.created').length, 0);
});

test('Redis 가 꺼져도 글은 올라가고, 다시 켜지면 두 서버가 이어져요', { skip: FAKE_ONLY }, async () => {
  const [onA, onB] = [await listen(a), await listen(b)];
  const { port } = redis;
  await redis.close();
  await until(async () => await redisOf(a) === 'disconnected' && await redisOf(b) === 'disconnected', '끊긴 것을 알기');
  assert.equal((await tweet(a, 'Redis 없이 쓴 글')).http, 201);
  await until(() => tweetsIn(onA, 'Redis 없이 쓴 글').length, '같은 서버의 화면에는 나타나기');
  assert.equal(tweetsIn(onB, 'Redis 없이 쓴 글').length, 0);
  const alone = [];
  for (const handle of ['nova', 'byte', 'sage', 'pixel']) alone.push(await follow(a, 'atlas', handle));
  assert.deepEqual(alone, [201, 201, 201, 429], '횟수 제한도 서버 안에서 계속 세요');
  redis = await fakeRedis({ port });
  await bothUp();
  await tweet(a, '다시 이어진 글');
  await until(() => tweetsIn(onB, '다시 이어진 글').length, '다른 서버의 화면에도 다시 나타나기');
});
