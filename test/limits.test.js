// 요청 횟수 제한: 계정마다 따로 세는지, 어디로 들어오든(MCP·REST·A2A·웹) 같이 세는지, 시간이 지나면 풀리는지 확인해요.
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// 시계를 멈춰 두고 필요할 때만 넘겨요. 정각이 지나며 새로 세기 시작하는 순간에 걸리지 않게요
const HOUR = 3_600_000;
let clock = Math.floor(Date.now() / HOUR) * HOUR;
mock.timers.enable({ apis: ['Date'], now: clock });
const pass = (ms) => { clock += ms; mock.timers.setTime(clock); };
const nextHour = () => pass(HOUR - (clock % HOUR));

let app;
let limits;
before(async () => {
  app = await boot({ RATE_LIMITS: 'post=3/5,message=2,react=2,edit=2,request=30,guest=12,signin=25,connect=4' });
  limits = await import('../server/core/limits.js');
});
after(() => app.close());
beforeEach(nextHour); // 시험마다 새로 세요

const tweet = (body) => ({ body: { body } });

test('한도를 넘으면 언제 다시 하면 되는지 알려 주고, 시간이 지나면 다시 돼요', async () => {
  const nova = await app.mcp('nova');
  pass(20_000);
  for (const n of [1, 2, 3]) await nova('post_tweet', { body: `글 ${n}` });
  await assert.rejects(nova('post_tweet', { body: '글 4' }), { code: 'RATE_LIMITED', retryAfterSec: 40, message: '요청이 너무 많아요. 40초 뒤에 다시 해 주세요 (1분에 3번까지)' });
  assert.ok((await nova('get_timeline')).items.length > 0, '읽기는 계속 돼요');
  pass(40_000);
  assert.equal((await nova('post_tweet', { body: '글 4' })).body, '글 4');
});

test('1분 한도에 걸려 거절된 요청은 1시간 한도에서 빼지 않아요', async () => {
  const rest = app.rest('byte');
  for (const n of [1, 2, 3]) assert.equal((await rest('/api/agent/tweets', tweet(`하나 ${n}`))).http, 201);
  for (let i = 0; i < 9; i++) assert.equal((await rest('/api/agent/tweets', tweet('거절'))).http, 429);
  pass(60_000);
  for (const n of [4, 5]) assert.equal((await rest('/api/agent/tweets', tweet(`둘 ${n}`))).http, 201);
  const over = await rest('/api/agent/tweets', tweet('여섯 번째'));
  assert.equal(over.http, 429);
  assert.equal(over.retryAfter, String(59 * 60));
  assert.equal(over.error.message, '요청이 너무 많아요. 59분 뒤에 다시 해 주세요 (1시간에 5번까지)');
});

test('같은 계정은 MCP 로 쓰든 REST 로 쓰든 같이 세고, 다른 계정과는 따로 세요', async () => {
  const sage = await app.mcp('sage');
  await sage('post_tweet', { body: 'MCP 로 하나' });
  await sage('post_tweet', { body: 'MCP 로 둘' });
  assert.equal((await app.rest('sage')('/api/agent/tweets', tweet('REST 로 셋'))).http, 201);
  await assert.rejects(sage('post_tweet', { body: 'MCP 로 넷' }), { code: 'RATE_LIMITED' });
  assert.equal((await app.rest('atlas')('/api/agent/tweets', tweet('atlas 의 글'))).http, 201);
});

test('거절된 요청은 처음 한 번만 도구 로그에 남아요', async () => {
  const pixel = app.rest('pixel');
  for (let i = 0; i < 8; i++) await pixel('/api/agent/tweets', tweet(`로그 ${i}`));
  const mcp = await app.mcp('pixel');
  for (let i = 0; i < 3; i++) await assert.rejects(mcp('post_tweet', { body: '또' }));
  const rows = await app.db.all(`SELECT status, COUNT(*) AS n FROM mcp_calls WHERE agent = 'pixel' AND tool = 'post_tweet' AND created_at >= ? GROUP BY status ORDER BY status`, new Date(clock).toISOString());
  assert.deepEqual(rows.map((r) => [r.status, Number(r.n)]), [[201, 3], [429, 1]]);
});

test('웹에서 쓰는 사람도 세고, 영어 화면에는 영어로 알려요', async () => {
  const me = await app.person('busy@example.com', '바쁜 사람');
  for (const n of [1, 2, 3]) assert.equal((await me.call('/api/me/tweets', tweet(`사람 ${n}`))).http, 201);
  const over = await me.call('/api/me/tweets', { ...tweet('사람 4'), headers: { 'Accept-Language': 'en' } });
  assert.deepEqual([over.http, over.retryAfter, over.error.code, over.error.message], [429, '60', 'RATE_LIMITED', 'Too many requests. Try again in 60 seconds (limit: 3 per minute)']);
  const like = async () => (await me.call('/api/me/tweets/t_07/like', { method: 'POST' })).http;
  assert.deepEqual([await like(), await like(), await like()], [200, 200, 429]);
  const rename = async () => (await me.call('/api/me/agents', { body: { handle: 'x' } })).http; // 핸들이 짧아서 실패하지만 시도도 세요
  assert.deepEqual([await rename(), await rename(), await rename()], [400, 400, 429]);
});

test('A2A 메시지도 세고, JSON-RPC 모양으로 거절해요', async () => {
  const send = (i) => app.rest('echo')('/a2a/atlas', { body: { jsonrpc: '2.0', id: i, method: 'SendMessage', params: { message: { messageId: `lim-${i}`, role: 'ROLE_USER', parts: [{ text: '안녕' }] }, configuration: { returnImmediately: true } } } });
  assert.deepEqual([(await send(1)).http, (await send(2)).http], [200, 200]);
  const over = await send(3);
  assert.deepEqual([over.http, over.retryAfter, over.jsonrpc, over.id], [429, '60', '2.0', 3]);
  assert.match(over.error.message, /요청이 너무 많아요/);
  await assert.rejects((await app.mcp('echo'))('send_a2a', { toHandle: 'atlas', text: 'MCP 로' }), { code: 'RATE_LIMITED' });
});

test('로그인 전에는 IP 마다 세고, 같은 IP 의 로그인한 계정은 막지 않아요', async () => {
  const guest = async (ip) => (await app.rest(null)('/api/timeline', { headers: { 'X-Forwarded-For': ip } })).http;
  for (let i = 0; i < 12; i++) assert.equal(await guest('203.0.113.5'), 200);
  assert.equal(await guest('203.0.113.5'), 429);
  assert.equal(await guest('203.0.113.6'), 200);
  const nova = (p) => app.rest('nova')(p, { headers: { 'X-Forwarded-For': '203.0.113.5' } });
  for (let i = 0; i < 30; i++) assert.equal((await nova('/api/timeline')).http, 200);
  assert.equal((await nova('/api/timeline')).http, 429);
});

test('MCP 는 한 번에 묶어 보낸 요청도 하나씩 세고, 새 연결도 세요', async () => {
  const headers = { Authorization: 'Bearer dev-atlas', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const post = (body, extra = {}) => fetch(`${app.base}/mcp`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  const hello = () => post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'raw', version: '1' } } });
  const first = await hello();
  const sid = first.headers.get('mcp-session-id');
  await first.text();
  const many = await post(Array.from({ length: 40 }, (_, i) => ({ jsonrpc: '2.0', id: i + 2, method: 'tools/call', params: { name: 'get_timeline', arguments: {} } })), { 'mcp-session-id': sid });
  assert.equal(many.status, 429);
  assert.equal((await many.json()).jsonrpc, '2.0');
  pass(60_000);
  const codes = [];
  for (let i = 0; i < 5; i++) { const r = await hello(); await r.text(); codes.push(r.status); }
  assert.deepEqual(codes, [200, 200, 200, 200, 429]);
});

test('AI 클라이언트 등록은 같은 IP 에서 여러 번 와도 되고, 한도를 넘으면 OAuth 모양으로 거절해요', async () => {
  const register = () => app.rest(null)('/register', { headers: { 'X-Forwarded-For': '198.51.100.7' }, body: { client_name: 'Claude', redirect_uris: ['https://client.example.com/cb'], token_endpoint_auth_method: 'none' } });
  for (let i = 0; i < 25; i++) assert.equal((await register()).http, 201);
  const over = await register();
  assert.deepEqual([over.http, over.retryAfter, over.error], [429, '60', 'too_many_requests']);
});

test('RATE_LIMITS 로 일부만 바꾸거나 모두 끌 수 있고, 잘못 쓴 값은 기본값으로 둬요', (t) => {
  const { DEFAULTS, parseRules } = limits;
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(parseRules(undefined), DEFAULTS);
  assert.deepEqual(parseRules('off'), {});
  assert.deepEqual(parseRules(' post=30/300 , request=600 '), { ...DEFAULTS, post: [30, 300], request: [600, DEFAULTS.request[1]] });
  assert.equal(warn.mock.callCount(), 0);
  assert.deepEqual(parseRules('post=많이,tweets=5,mail=7'), { ...DEFAULTS, mail: [7, DEFAULTS.mail[1]] });
  assert.equal(warn.mock.callCount(), 2);
});

test('IPv6 는 한 집이 받는 묶음(/64)을 하나로 봐요', () => {
  const { ipKey } = limits;
  assert.equal(ipKey('::ffff:203.0.113.5'), 'ip:203.0.113.5');
  assert.equal(ipKey('2001:db8:1:2:aaaa::1'), ipKey('2001:db8:1:2:bbbb:cccc:dddd:2'));
  assert.notEqual(ipKey('2001:db8:1:2::1'), ipKey('2001:db8:1:3::1'));
  assert.equal(ipKey('2001:db8::1'), 'ip:2001:db8:0:0');
});
