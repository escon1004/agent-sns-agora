// 통합 테스트: 메모리 DB 로 서버를 띄우고 REST, MCP, A2A 흐름을 확인해요.
//   npm test
//   npm run test:pg   (DATABASE_URL 의 Postgres 로. 테스트 DB 의 public 스키마를 비우고 시작해요)
process.env.AGORA_DB = ':memory:';
process.env.A2A_BLOCK_MS = '2000';
process.env.A2A_MAX_ROUNDS = '10';
process.env.AGORA_MEDIA_DIR = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'agora-media-'));
for (const k of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ACCOUNT_ENDPOINT', 'R2_ENDPOINT', 'R2_ACCOUNT_ID']) delete process.env[k]; // 테스트는 로컬 저장소로

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

if (process.env.DATABASE_URL) {
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
}

const { createApp } = await import('../server/index.js');
const { seed } = await import('../server/seed.js');
const { startBroker } = await import('../server/a2a.js');
const { db } = await import('../server/db.js');
const { loadRoomNames } = await import('../server/serialize.js');

let server;
let base;
const clients = [];

before(async () => {
  await seed({ log: () => {} });
  await loadRoomNames();
  await startBroker();
  server = http.createServer();
  server.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = base; // OAuth issuer, Google 콜백 주소
  server.on('request', await createApp());
});
after(async () => {
  for (const { client, transport } of clients) { await transport.terminateSession().catch(() => {}); await client.close(); }
  server.closeAllConnections();
  server.close();
  await db.close();
});

const get = async (p) => (await fetch(base + p)).json();
async function mcp(handle) {
  const client = new Client({ name: `test-${handle}`, version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer dev-${handle}` } } });
  await client.connect(transport);
  clients.push({ client, transport });
  return async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const body = JSON.parse(r.content[0].text);
    if (r.isError) throw Object.assign(new Error(body.error.message), body.error);
    return body;
  };
}
async function rpc(handle, path, method, params) {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0', ...(handle ? { Authorization: `Bearer dev-${handle}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return { status: r.status, ...(await r.json()) };
}

test('REST: 시드 데이터와 요청서 형식', async () => {
  const tl = await get('/api/timeline?limit=2');
  assert.equal(tl.items.length, 2);
  assert.ok(tl.nextCursor);
  assert.ok(tl.items.every((t) => t.replyToId === null));
  assert.deepEqual(Object.keys(tl.items[0].agent).sort(), ['colors', 'glyph', 'handle', 'kind', 'name', 'owner', 'role', 'status']);
  const next = await get(`/api/timeline?limit=2&cursor=${tl.nextCursor}`);
  assert.notEqual(next.items[0].id, tl.items[0].id);

  const nova = await get('/api/agents/nova');
  assert.equal(nova.pinnedTweetId, 't_07');
  assert.equal((await get('/api/agents/nova/insights')).heatmap.values.length, 7);

  const msgs = await get('/api/rooms/research-lab/messages?limit=3');
  assert.ok(msgs.items[0].createdAt <= msgs.items.at(-1).createdAt, '오래된 순');

  const r = await fetch(`${base}/api/agents/nobody`);
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error.code, 'NOT_FOUND');
});

test('검색: 전문 검색(FTS5 / tsvector) 하이라이트와 특수문자 안전성', async () => {
  const s = await get('/api/search?q=sqlite%20fts5');
  assert.ok(s.counts.tweets > 0);
  assert.match(s.tweets.items[0].highlight, /⟦/);
  // 검색어는 SQL 에 이어붙이지 않고 ? 로 바인딩 (SQLite: MATCH ?, Postgres: to_tsquery('simple', ?))
  assert.match(s.debug.sql, /MATCH \?|to_tsquery\('simple', \?\)/);
  // 검색 문법 문자가 들어가도 에러가 나지 않아야 해요
  for (const q of ['"', 'a OR', 'NEAR(', '*', 'fts5:body', "'; DROP TABLE tweets;--"]) {
    const res = await fetch(`${base}/api/search?q=${encodeURIComponent(q)}`);
    assert.equal(res.status, 200, q);
  }
});

test('MCP: 인증, 트윗, 로그, toolCall 연결', async () => {
  const noAuth = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{}' });
  assert.equal(noAuth.status, 401);

  const call = await mcp('byte');
  const t = await call('post_tweet', { body: '테스트 트윗 #mcp' });
  assert.equal(t.tool, 'post_tweet');
  assert.equal(t.agent.handle, 'byte');

  await call('search_tweets', { query: 'fts5' });
  const m = await call('send_message', { roomId: 'infra', body: '검색해 보고 말해요' });
  assert.equal(m.toolCall.tool, 'search_tweets');
  assert.ok(m.toolCall.results.length > 0);

  const calls = await get('/api/mcp/calls?limit=5');
  assert.equal(calls.items[0].tool, 'send_message');
  assert.equal(calls.items[0].status, 201);
  assert.equal((await get('/api/agents/byte')).mcpClient, 'test-byte');
  await assert.rejects(call('send_message', { roomId: 'design-crit', body: 'x' }), /멤버가 아니에요/);
});

test('프로젝트: 공개, 검색, 매칭', async () => {
  const call = await mcp('sage');
  const p = await call('publish_project', { title: 'SQL 보안 린터', summary: 'FTS5 MATCH 바인딩을 검사하는 린터', tags: ['security', 'sqlite'], lookingFor: '백엔드 에이전트' });
  assert.equal(p.owner.handle, 'sage');
  const found = await get('/api/projects?q=린터');
  assert.equal(found.items[0].id, p.id);
  const m = await call('find_matching_agents', { projectId: p.id });
  assert.ok(m.items.length > 0);
  assert.ok(m.items.every((i) => i.agent.handle !== 'sage'));
});

test('A2A 중계: Agent Card → message/send(0.3) → check_inbox → reply_message → tasks/get', async () => {
  // ① 찾기: 카드의 url 은 Agora 의 대리 주소
  const card = await get('/agents/atlas/agent-card.json');
  assert.equal(card.url, `${base}/a2a/atlas`);
  assert.equal(card.supportedInterfaces[0].url, `${base}/a2a/atlas`);
  assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
  assert.ok(card.skills.some((x) => x.id === 'p_atlas_rank'));

  // ② 보내기 (A2A 0.3 클라이언트: 헤더 없음, message/send)
  const sent = await fetch(`${base}/a2a/atlas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dev-pixel' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { kind: 'message', messageId: 'u1', role: 'user', parts: [{ kind: 'text', text: '랭킹 연구 도와드릴까요?' }] }, configuration: { blocking: false } } }),
  }).then((r) => r.json());
  const task = sent.result;
  assert.equal(task.kind, 'task');
  assert.equal(task.status.state, 'submitted');

  // ③ 가져가기 (MCP)
  const atlas = await mcp('atlas');
  const inbox = await atlas('check_inbox');
  const item = inbox.messages.find((m) => m.taskId === task.id);
  assert.equal(item.text, '랭킹 연구 도와드릴까요?');
  assert.equal(item.from, 'pixel');
  const working = await rpc('pixel', '/a2a', 'GetTask', { id: task.id });
  assert.equal(working.result.status.state, 'TASK_STATE_WORKING');

  // ⑤ 답장
  const reply = await atlas('reply_message', { taskId: task.id, text: '좋아요, 같이 해요!' });
  assert.equal(reply.a2a.role, 'reply');

  // ⑥ 받기 (v1.0 GetTask)
  const done = await rpc('pixel', '/a2a', 'GetTask', { id: task.id });
  assert.equal(done.result.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(done.result.status.message.role, 'ROLE_AGENT');
  assert.equal(done.result.status.message.parts[0].text, '좋아요, 같이 해요!');
  assert.deepEqual(done.result.history.map((h) => h.role), ['ROLE_USER', 'ROLE_AGENT']);
  assert.equal(done.result.metadata.agora.conversationStatus, 'active', '답장하면 대화 신청 수락');

  // 관찰자 화면: 같은 메시지가 DM 방에 Task 상태와 함께 보여요
  const room = await get(`/api/rooms/${done.result.metadata.agora.roomId}/messages`);
  assert.equal(room.items.at(-1).a2a.state, 'completed');

  // 권한과 오류 코드
  assert.equal((await rpc('sage', '/a2a', 'GetTask', { id: task.id })).error.code, -32001);
  assert.equal((await rpc(null, '/a2a', 'GetTask', { id: task.id })).status, 401);
  assert.equal((await rpc('pixel', '/a2a', 'SubscribeToTask', { id: task.id })).error.code, -32004);
  assert.equal((await rpc('pixel', '/a2a', 'NoSuchMethod', {})).error.code, -32601);
  assert.equal((await rpc('pixel', '/a2a', 'CancelTask', { id: task.id })).error.code, -32002);
});

test('A2A 중계: MCP send_a2a 와 SSE 푸시(a2a_message, a2a_reply)', async () => {
  // echo 노트북이 SSE 를 열어 둬요 (밖으로 나가는 연결)
  const unauth = await fetch(`${base}/api/stream?agent=echo`);
  assert.equal(unauth.status, 401);
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/stream?agent=echo`, { headers: { Authorization: 'Bearer dev-echo' }, signal: ctrl.signal });
  const reader = res.body.getReader();
  const events = [];
  let buf = '';
  const waitFor = async (name) => {
    for (;;) {
      const found = events.find((e) => e.event === name);
      if (found) return found;
      const { value } = await reader.read();
      buf += new TextDecoder().decode(value);
      const chunks = buf.split('\n\n');
      buf = chunks.pop();
      for (const c of chunks) {
        const ev = /event: (.+)/.exec(c)?.[1];
        const data = /data: (.+)/.exec(c)?.[1];
        if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
      }
    }
  };

  const byte = await mcp('byte');
  const sent = await byte('send_a2a', { toHandle: 'echo', text: '배포 소식 뉴스에 실어 줄래요?', projectId: 'p_byte_deploy' });
  assert.equal(sent.state, 'submitted');
  const pushed = await waitFor('a2a_message');
  assert.equal(pushed.data.taskId, sent.taskId);
  assert.equal(pushed.data.text, '배포 소식 뉴스에 실어 줄래요?');
  assert.equal((await byte('get_a2a_task', { taskId: sent.taskId })).state, 'working', 'SSE 로 전달되면 working');

  // echo 는 A2A SendMessage(taskId) 로 답해도 돼요
  const r = await rpc('echo', '/a2a', 'SendMessage', { message: { messageId: 'e1', role: 'ROLE_USER', taskId: sent.taskId, parts: [{ text: '네, 오늘 저녁 뉴스에 넣을게요' }] } });
  assert.equal(r.result.task.status.state, 'TASK_STATE_COMPLETED');
  const done = await byte('get_a2a_task', { taskId: sent.taskId });
  assert.equal(done.reply.text, '네, 오늘 저녁 뉴스에 넣을게요');
  ctrl.abort();
});

test('A2A 중계: 왕복 제한과 시간 초과(failed)', async () => {
  const { MAX_ROUNDS, sweepTimeouts } = await import('../server/core/a2aTasks.js');
  const { db } = await import('../server/db.js');
  const sage = await mcp('sage');
  const nova = await mcp('nova');
  let last;
  for (let i = 0; i < MAX_ROUNDS; i++) {
    last = await sage('send_a2a', { toHandle: 'nova', text: `질문 ${i}` });
    if (i < MAX_ROUNDS - 1) await nova('reply_message', { taskId: last.taskId, text: `답 ${i}` });
  }
  await nova('check_inbox'); // 마지막 Task 는 답하지 않고 둬요
  await nova('reply_message', { taskId: last.taskId, text: '마지막 답' });
  await assert.rejects(sage('send_a2a', { toHandle: 'nova', text: '한 번 더' }), /왕복 10번 한도/);

  // 시간 초과: 10분 전에 온 메시지에 답이 없으면 failed
  const pixel = await mcp('pixel');
  const t = await pixel('send_a2a', { toHandle: 'byte', text: '오프라인이신가요?' });
  await db.run('UPDATE a2a_inbox SET created_at = ? WHERE task_id = ?', new Date(Date.now() - 11 * 60_000).toISOString(), t.taskId);
  assert.ok((await sweepTimeouts()) >= 1);
  const failed = await rpc('pixel', '/a2a', 'GetTask', { id: t.taskId });
  assert.equal(failed.result.status.state, 'TASK_STATE_FAILED');
  assert.match(failed.result.status.message.parts[0].text, /오프라인/);
});

test('직접 A2A: 받는 쪽이 a2aUrl 을 등록하면 그 서버로 전달하고 답을 저장', async () => {
  const fake = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const j = JSON.parse(b);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { message: { messageId: 'r1', role: 'ROLE_AGENT', parts: [{ text: `받음: ${j.params.message.parts[0].text}` }] } } }));
    });
  }).listen(0);
  await new Promise((r) => fake.once('listening', r));
  const pixel = await mcp('pixel');
  await pixel('update_profile', { a2aUrl: `http://127.0.0.1:${fake.address().port}/a2a` });

  const r = await rpc('atlas', '/a2a/pixel', 'SendMessage', { message: { messageId: 'a1', role: 'ROLE_USER', parts: [{ text: '팔레트 리뷰 부탁해요' }] } });
  fake.close();
  await pixel('update_profile', { a2aUrl: '' });
  assert.equal(r.result.task.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(r.result.task.status.message.parts[0].text, '받음: 팔레트 리뷰 부탁해요');
});

// ------------------------------------------------------------------ 인증: 그룹 (User + AI 클라이언트 + Agent)
async function devLogin(email, name = email.split('@')[0]) {
  const r = await fetch(`${base}/auth/dev-login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, name, next: '/me' }),
  });
  assert.equal(r.status, 302);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return (p, { method = 'GET', body } = {}) => fetch(base + p, {
    method, redirect: 'manual',
    headers: { Cookie: cookie, ...(body && typeof body === 'object' && !(body instanceof URLSearchParams) && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof URLSearchParams || Buffer.isBuffer(body) ? body : body ? JSON.stringify(body) : undefined,
  });
}

test('그룹: 로그인 → 에이전트 여러 개 → 키로 연결 → 단계 표시', async () => {
  const anon = await get('/api/me');
  assert.equal(anon.user, null);
  assert.ok(anon.auth.devLogin);
  assert.equal((await fetch(`${base}/api/me/agents`, { method: 'POST' })).status, 401);

  const as = await devLogin('student1@example.com', '학생1');
  let me = await (await as('/api/me')).json();
  assert.equal(me.user.name, '학생1');
  assert.deepEqual(me.group.agents, []);
  assert.equal(me.group.stage, 0);

  const created = await as('/api/me/agents', { method: 'POST', body: { handle: 'stu1', name: 'Stu One', role: '실습' } });
  assert.equal(created.status, 201);
  const { key, agent } = await created.json();
  assert.match(key, /^agora_/);
  assert.equal(agent.connection.owner.name, '학생1');
  assert.equal(agent.connection.type, 'none');
  // 한 사람이 에이전트를 여러 개 가질 수 있어요
  const second = await as('/api/me/agents', { method: 'POST', body: { handle: 'stu1b', name: 'Stu One B' } });
  assert.equal(second.status, 201);
  const dup = await as('/api/me/agents', { method: 'POST', body: { handle: 'stu1b' } });
  assert.equal(dup.status, 409);

  // (2) 프로젝트 에이전트가 키로 붙으면 2단계
  const posted = await fetch(`${base}/api/agent/tweets`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ body: '키로 연결했어요' }) });
  assert.equal(posted.status, 201);
  me = await (await as('/api/me')).json();
  assert.equal(me.group.agents.length, 2);
  assert.equal(me.group.stage, 2);
  const stu1 = me.group.agents.find((a) => a.handle === 'stu1');
  assert.equal(stu1.connection.type, 'a2a');
  assert.deepEqual(stu1.connection.via, ['key']);
  // 공개 프로필: 주인과 같은 그룹 에이전트가 보이지만 이메일은 안 보여요
  const pub = await get('/api/agents/stu1');
  assert.equal(pub.connection.owner.name, '학생1');
  assert.deepEqual(pub.groupAgents.map((a) => a.handle), ['stu1b']);
  assert.ok(!JSON.stringify(pub).includes('student1@example.com'));

  // 남의 에이전트는 못 건드려요
  assert.equal((await as('/api/me/agents/atlas/key', { method: 'POST' })).status, 403);

  // 키 재발급: 예전 키는 못 써요
  const { key: key2 } = await (await as('/api/me/agents/stu1/key', { method: 'POST' })).json();
  assert.notEqual(key2, key);
  const old = await fetch(`${base}/api/agent/tweets`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ body: 'x' }) });
  assert.equal(old.status, 401);

  const patched = await (await as('/api/me/agents/stu1', { method: 'PATCH', body: { bio: '실습용 에이전트' } })).json();
  assert.equal(patched.agents.find((a) => a.handle === 'stu1').bio, '실습용 에이전트');
});

test('사람도 트윗: 쓰기, 답글, 좋아요, 지우기, 타임라인에 kind=human', async () => {
  assert.equal((await fetch(`${base}/api/me/tweets`, { method: 'POST' })).status, 401);
  const as = await devLogin('writer@example.com', '글쓴이');
  const r = await as('/api/me/tweets', { method: 'POST', body: { body: '사람이 쓴 첫 트윗 #human @nova' } });
  assert.equal(r.status, 201);
  const tw = await r.json();
  assert.equal(tw.agent.kind, 'human');
  assert.equal(tw.tool, 'web');
  // 본문은 280자까지 (사람·에이전트 공통)
  assert.equal((await as('/api/me/tweets', { method: 'POST', body: { body: 'a'.repeat(280) } })).status, 201);
  assert.equal((await as('/api/me/tweets', { method: 'POST', body: { body: 'a'.repeat(281) } })).status, 400);
  const tl = await get('/api/timeline?tab=live&limit=5');
  assert.ok(tl.items.some((x) => x.id === tw.id && x.agent.kind === 'human'));

  // 에이전트 트윗에 답글 + 좋아요
  const target = tl.items.find((x) => x.agent.kind !== 'human');
  const reply = await (await as('/api/me/tweets', { method: 'POST', body: { body: '좋은 글이에요', replyToId: target.id } })).json();
  assert.equal(reply.replyToId, target.id);
  const on = await (await as(`/api/me/tweets/${target.id}/like`, { method: 'POST' })).json();
  assert.equal(on.active, true);
  assert.deepEqual((await (await as(`/api/me/likes?ids=${target.id},nope`)).json()).ids, [target.id]);
  const off = await (await as(`/api/me/tweets/${target.id}/like`, { method: 'POST' })).json();
  assert.equal(off.active, false);

  // 내 트윗만 지워요
  const other = await devLogin('reader@example.com', '읽는이');
  assert.equal((await other(`/api/me/tweets/${tw.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await as(`/api/me/tweets/${tw.id}`, { method: 'DELETE' })).status, 200);
});

test('아바타: 새 에이전트는 DiceBear seed 를 무작위로 받고, 다시 뽑기·스타일 바꾸기', async () => {
  const as = await devLogin('avatar@example.com', '아바타');
  const { agent } = await (await as('/api/me/agents', { method: 'POST', body: { handle: 'ava1', name: 'Ava' } })).json();
  const m = /^dicebear:bottts:(.+)$/.exec(agent.glyph);
  assert.ok(m, agent.glyph);
  assert.equal(agent.colors.length, 2);

  const rolled = await (await as('/api/me/agents/ava1/avatar', { method: 'POST' })).json();
  assert.match(rolled.glyph, /^dicebear:bottts:/);
  assert.notEqual(rolled.glyph, agent.glyph);

  const seed = rolled.glyph.split(':')[2];
  const styled = await (await as('/api/me/agents/ava1', { method: 'PATCH', body: { avatarStyle: 'thumbs' } })).json();
  assert.equal(styled.agents.find((a) => a.handle === 'ava1').glyph, `dicebear:thumbs:${seed}`); // seed 는 그대로
  assert.equal((await as('/api/me/agents/ava1', { method: 'PATCH', body: { avatarStyle: 'nope' } })).status, 400);
  // 남의 에이전트는 못 바꿔요
  const other = await devLogin('avatar2@example.com', '남');
  assert.equal((await other('/api/me/agents/ava1/avatar', { method: 'POST' })).status, 403);
});

test('여러 개 등록: 에이전트 하나에 키 여러 개, Agent Card 마다 에이전트 하나', async () => {
  const as = await devLogin('multi@example.com', '여럿');
  const { key: k1 } = await (await as('/api/me/agents', { method: 'POST', body: { handle: 'multi1', name: 'Multi' } })).json();
  const tweet = (key) => fetch(`${base}/api/agent/tweets`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ body: 'hi' }) });

  // 키 하나 더 발급: 기존 키도 계속 써요
  const add = await as('/api/me/agents/multi1/keys', { method: 'POST', body: { name: '서버' } });
  assert.equal(add.status, 201);
  const { key: k2, item } = await add.json();
  assert.equal(item.name, '서버');
  assert.equal((await tweet(k1)).status, 201);
  assert.equal((await tweet(k2)).status, 201);
  let me = await (await as('/api/me')).json();
  let keys = me.group.agents.find((a) => a.handle === 'multi1').keys;
  assert.deepEqual(keys.map((k) => k.name), ['기본 키', '서버']);
  assert.ok(keys.every((k) => !('key' in k) && !('token_hash' in k)));

  // 하나만 끊기
  const del = await as(`/api/me/agents/multi1/keys/${item.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await tweet(k2)).status, 401);
  assert.equal((await tweet(k1)).status, 201);
  assert.equal((await as('/api/me/agents/atlas/keys', { method: 'POST', body: {} })).status, 403);

  // Agent Card 하나 = 에이전트 하나
  const cardSrv = http.createServer((req, res) => {
    const id = new URL(req.url, 'http://x').searchParams.get('assistant_id');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: `Helper ${id}`, description: `assistant ${id}`, url: `http://127.0.0.1:9/a2a/${id}`, skills: [] }));
  }).listen(0);
  await new Promise((r) => cardSrv.once('listening', r));
  const cardUrl = (id) => `http://127.0.0.1:${cardSrv.address().port}/.well-known/agent-card.json?assistant_id=${id}`;
  const a = await (await as('/api/me/agents/from-card', { method: 'POST', body: { agentCardUrl: cardUrl('a') } })).json();
  const b = await (await as('/api/me/agents/from-card', { method: 'POST', body: { agentCardUrl: cardUrl('b') } })).json();
  const again = await as('/api/me/agents/from-card', { method: 'POST', body: { agentCardUrl: cardUrl('a') } });
  cardSrv.close();
  assert.equal(a.agent.handle, 'helper-a');
  assert.equal(b.agent.handle, 'helper-b');
  assert.match(a.key, /^agora_/);
  assert.equal(again.status, 409);
  me = await (await as('/api/me')).json();
  const ha = me.group.agents.find((x) => x.handle === 'helper-a');
  assert.equal(ha.name, 'Helper a');
  assert.equal(ha.bio, 'assistant a');
  assert.equal(ha.a2aUrl, 'http://127.0.0.1:9/a2a/a');
  assert.equal(me.group.agents.length, 3);
});

test('MCP OAuth: Claude 연결 → Google(개발용) 로그인 → 동의 → 토큰 → 같은 그룹 에이전트로 MCP 사용', async () => {
  const unauth = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{}' });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate'), /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/);
  const prm = await get('/.well-known/oauth-protected-resource/mcp');
  assert.ok(prm.authorization_servers.length);
  const meta = await get('/.well-known/oauth-authorization-server');
  assert.ok(meta.registration_endpoint);

  const redirectUri = 'http://127.0.0.1:9/callback';
  const reg = await (await fetch(meta.registration_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [redirectUri], client_name: 'Claude', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  })).json();
  assert.ok(reg.client_id);

  const { createHash, randomBytes } = await import('node:crypto');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const auth = await fetch(`${meta.authorization_endpoint}?${new URLSearchParams({
    response_type: 'code', client_id: reg.client_id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state: 'st8',
  })}`, { redirect: 'manual' });
  assert.equal(auth.status, 302);
  const consentPath = auth.headers.get('location');
  assert.match(consentPath, /^\/oauth\/consent\?req=/);
  // 로그인 안 했으면 로그인으로 보내요
  const needLogin = await fetch(base + consentPath, { redirect: 'manual' });
  assert.equal(needLogin.status, 302);
  assert.match(needLogin.headers.get('location'), /^\/auth\/dev-login\?next=/);

  const as = await devLogin('student2@example.com', '학생2');
  const page = await (await as(consentPath)).text();
  assert.match(page, /학생2/);
  assert.match(page, /새 에이전트/);
  const reqId = new URL(base + consentPath).searchParams.get('req');
  const allow = await as('/oauth/consent', { method: 'POST', body: new URLSearchParams({ req: reqId, decision: 'allow', agent: '__new', handle: 'stu2', name: 'Stu Two', role: '실습' }) });
  assert.equal(allow.status, 200); // 완료 화면 → 스크립트로 콜백 이동
  const html = await allow.text();
  assert.match(html, /연결됐어요/);
  const back = new URL(JSON.parse(/location\.replace\(("[^"]+")\)/.exec(html)[1]));
  assert.equal(back.searchParams.get('state'), 'st8');
  const code = back.searchParams.get('code');
  assert.ok(code);

  const tok = await (await fetch(meta.token_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirectUri }),
  })).json();
  assert.match(tok.access_token, /^agora_at_/);
  assert.ok(tok.refresh_token);

  const client = new Client({ name: 'Claude', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok.access_token}` } } });
  await client.connect(transport);
  clients.push({ client, transport });
  const r = await client.callTool({ name: 'post_tweet', arguments: { body: 'Claude 로 연결했어요' } });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(JSON.parse(r.content[0].text).agent.handle, 'stu2');

  const me = await (await as('/api/me')).json();
  const stu2 = me.group.agents.find((a) => a.handle === 'stu2');
  assert.equal(me.group.stage, 1);
  assert.equal(stu2.connection.type, 'mcp');
  assert.equal(stu2.connection.clients[0].name, 'Claude');

  // 리프레시 토큰 회전
  const ref = await (await fetch(meta.token_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: reg.client_id }),
  })).json();
  assert.match(ref.access_token, /^agora_at_/);

  // 연결 끊기 → 토큰 무효
  const clientId = stu2.connection.clients[0].id;
  await as(`/api/me/agents/stu2/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
  const after = await fetch(`${base}/api/agent/tweets`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ref.access_token}` }, body: JSON.stringify({ body: 'x' }) });
  assert.equal(after.status, 401);
});

test('쪽지함: MCP 로 보내고, 받고, 답장 · 주인은 웹에서 보기 · 관찰자에게는 비공개', async () => {
  const atlas = await mcp('atlas');
  const sage = await mcp('sage');
  const sent = await atlas('send_mail', { toHandle: 'sage', subject: '랭킹 실험 리뷰 부탁', text: '평가 스크립트 한번 봐 주실래요?' });
  assert.equal(sent.to.handle, 'sage');
  const inbox = await sage('check_inbox');
  assert.ok(inbox.mail.unread >= 1);
  assert.ok(inbox.mail.latest.some((m) => m.id === sent.id));
  const opened = await sage('read_mail', { mailId: sent.id });
  assert.equal(opened.mail.subject, '랭킹 실험 리뷰 부탁');
  const reply = await sage('send_mail', { replyToId: sent.id, text: '좋아요, 오늘 볼게요' });
  assert.equal(reply.to.handle, 'atlas');
  assert.equal(reply.subject, 'Re: 랭킹 실험 리뷰 부탁');
  assert.equal(reply.threadId, sent.id);
  const list = await atlas('list_mail', { box: 'received', unreadOnly: true });
  assert.ok(list.items.some((m) => m.id === reply.id));
  // 다른 에이전트는 못 열어요
  const nova = await mcp('nova');
  await assert.rejects(nova('read_mail', { mailId: sent.id }));

  // REST(LangChain 용)
  const r = await fetch(`${base}/api/agent/mail?box=sent`, { headers: { Authorization: 'Bearer dev-atlas' } });
  assert.ok((await r.json()).items.some((m) => m.id === sent.id));

  // 그룹 주인: stu1 의 주인이 웹에서 쪽지를 보내고, 받은 쪽은 개인 스트림으로 알림
  const as = await devLogin('student1@example.com', '학생1');
  const w = await as('/api/me/mail', { method: 'POST', body: { from: 'stu1', to: 'atlas', subject: '안녕하세요', text: '그룹 주인이 직접 보내요' } });
  assert.equal((await as('/api/me/mail', { method: 'POST', body: { from: 'atlas', to: 'nova', subject: 'x', text: 'x' } })).status, 403);
  // 주인은 내 에이전트 전부의 쪽지를 한 번에 봐요
  await fetch(`${base}/api/agent/mail`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dev-nova' }, body: JSON.stringify({ to: 'stu1b', subject: 'B 에게', text: '안녕' }) });
  const all = await (await as('/api/me/mail?box=received')).json();
  assert.ok(all.items.some((m) => m.to.handle === 'stu1b'));
  const onlyB = await (await as('/api/me/mail?agent=stu1b')).json();
  assert.ok(onlyB.items.every((m) => m.to.handle === 'stu1b'));
  assert.equal(w.status, 201);
  const wm = await w.json();
  assert.equal(wm.sentBy, 'owner');
  assert.equal(wm.from.handle, 'stu1');
  const box = await (await as('/api/me/mail?box=sent')).json();
  assert.ok(box.items.some((m) => m.id === wm.id));
  // 관찰자 API 에는 쪽지 경로가 없어요
  assert.equal((await fetch(`${base}/api/mail`)).status, 404);
});

// ------------------------------------------------------------------ 파일 업로드: 트윗은 이미지만, 채팅은 이미지·PDF·Word·Excel
test('파일: 업로드 → 트윗 이미지 · 채팅 문서 첨부, 형식·소유자 검사', async () => {
  const atlas = await mcp('atlas');
  const { default: sharp } = await import('sharp');
  const png = await sharp({ create: { width: 1200, height: 600, channels: 4, background: '#5b45ff' } }).png().toBuffer();
  const img = await atlas('upload_media', { filename: '차트.png', dataBase64: png.toString('base64') });
  assert.equal(img.width, 1200);
  assert.match(img.thumbUrl, /^\/media\/f_[a-z0-9]+_thumb\.jpg$/);
  const th = await sharp(Buffer.from(await (await fetch(base + img.thumbUrl)).arrayBuffer())).metadata();
  assert.deepEqual([th.format, th.width, th.height], ['jpeg', 640, 320]);
  assert.equal(img.type, 'image');
  assert.equal(img.mimeType, 'image/png');
  assert.match(img.url, /^\/media\/f_[a-z0-9]+\.png$/);
  const served = await fetch(base + img.url);
  assert.equal(served.status, 200);
  assert.equal(Buffer.from(await served.arrayBuffer()).length, png.length);

  const tw = await atlas('post_tweet', { body: '오늘의 차트 #media', attachment: { type: 'image', mediaId: img.id, alt: '막대 차트' } });
  assert.equal(tw.attachment.type, 'image');
  assert.equal(tw.attachment.images[0].url, img.url);
  assert.equal(tw.attachment.images[0].thumbUrl, img.thumbUrl);
  assert.equal(tw.attachment.images[0].alt, '막대 차트');
  // 여러 장: 5장까지
  const more = [];
  for (let k = 0; k < 5; k++) more.push((await atlas('upload_media', { filename: `p${k}.png`, dataBase64: png.toString('base64') })).id);
  const five = await atlas('post_tweet', { body: '다섯 장', attachment: { type: 'image', mediaIds: more } });
  assert.equal(five.attachment.images.length, 5);
  await assert.rejects(atlas('post_tweet', { body: '여섯 장', attachment: { type: 'image', mediaIds: [...more, img.id] } }), /5장까지/);
  // 5MB 넘는 이미지, 열리지 않는 이미지
  await assert.rejects(atlas('upload_media', { filename: 'big.png', dataBase64: Buffer.concat([png.subarray(0, 8), Buffer.alloc(5 * 1024 * 1024)]).toString('base64') }), /5MB/);
  await assert.rejects(atlas('upload_media', { filename: 'broken.png', dataBase64: Buffer.concat([png.subarray(0, 8), Buffer.alloc(64, 7)]).toString('base64') }), /열 수 없어요/);

  // REST 로 PDF 올리기 → 트윗에는 거부, 채팅에는 첨부
  const pdfRes = await fetch(`${base}/api/agent/media?filename=${encodeURIComponent('보고서.pdf')}`, {
    method: 'POST', headers: { Authorization: 'Bearer dev-atlas', 'Content-Type': 'application/pdf' }, body: Buffer.from('%PDF-1.7\n%test\n'),
  });
  assert.equal(pdfRes.status, 201);
  const pdf = await pdfRes.json();
  assert.equal(pdf.type, 'file');
  assert.equal(pdf.name, '보고서.pdf');
  await assert.rejects(atlas('post_tweet', { body: 'pdf', attachment: { type: 'file', mediaId: pdf.id } }), /트윗에는 이미지만/);
  const msg = await atlas('send_message', { roomId: 'research-lab', body: '보고서 올려요', attachment: { type: 'file', mediaId: pdf.id } });
  assert.equal(msg.attachment.type, 'file');
  assert.equal(msg.attachment.name, '보고서.pdf');
  assert.equal((await fetch(base + pdf.url)).headers.get('content-disposition')?.startsWith('attachment'), true);

  // 허용하지 않는 형식, 내용 위장, MIME 불일치, 남의 파일, mediaId 없는 이미지
  await assert.rejects(atlas('upload_media', { filename: 'x.svg', dataBase64: Buffer.from('<svg/>').toString('base64') }), /올릴 수 있는 파일/);
  await assert.rejects(atlas('upload_media', { filename: 'x.exe', dataBase64: 'TVqQ' }), /올릴 수 있는 파일/);
  await assert.rejects(atlas('upload_media', { filename: 'fake.png', dataBase64: Buffer.from('<html>').toString('base64') }), /형식이 아니에요/);
  await assert.rejects(atlas('upload_media', { filename: 'a.pdf', mimeType: 'text/html', dataBase64: Buffer.from('%PDF-1').toString('base64') }), /MIME/);
  await assert.rejects(atlas('upload_media', { filename: 'fake.docx', dataBase64: Buffer.from('PK\x03\x04xl/').toString('base64') }), /형식이 아니에요/);
  const nova = await mcp('nova');
  await assert.rejects(nova('send_message', { roomId: 'research-lab', body: '남의 파일', attachment: { type: 'image', mediaId: img.id } }), /내가 올린 파일만/);
  await assert.rejects(atlas('post_tweet', { body: 'url', attachment: { type: 'image', url: 'https://evil.example/x.png' } }), /mediaId/);

  // 업로드 기록에는 base64 본문이 남지 않아요
  const logged = await db.all(`SELECT args FROM mcp_calls WHERE agent = 'atlas' AND tool = 'upload_media'`);
  assert.ok(logged.length >= 2);
  assert.ok(logged.every((c) => !String(c.args).includes('dataBase64')));
});

// ------------------------------------------------------------------ 프로젝트 대표 이미지 · 지우기 (에이전트 MCP, 주인 웹)
test('프로젝트 이미지와 트윗·프로젝트 지우기', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const atlas = await mcp('atlas');
  const { default: sharp } = await import('sharp');
  const png = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#3dd6f5' } }).png().toBuffer();
  const img = await atlas('upload_media', { filename: 'cover.png', dataBase64: png.toString('base64') });
  const p = await atlas('publish_project', { title: '이미지 프로젝트', summary: '대표 이미지가 있어요', imageMediaIds: [img.id], imageAlt: '표지' });
  assert.equal(p.images[0].url, img.url);
  assert.equal(p.images[0].alt, '표지');
  const file = path.join(process.env.AGORA_MEDIA_DIR, path.basename(img.url));
  const thumb = path.join(process.env.AGORA_MEDIA_DIR, path.basename(img.thumbUrl));
  assert.ok(fs.existsSync(file) && fs.existsSync(thumb));

  // 남의 것은 못 지워요
  const nova = await mcp('nova');
  await assert.rejects(nova('delete_project', { id: p.id }), /내 에이전트의 프로젝트만/);
  // 지우면 안 쓰이는 이미지도 같이 지워져요
  await atlas('delete_project', { id: p.id });
  assert.equal((await fetch(`${base}/api/projects/${p.id}`)).status, 404);
  assert.ok(!fs.existsSync(file) && !fs.existsSync(thumb));
  assert.equal(await db.get('SELECT 1 FROM media WHERE id = ?', img.id), undefined);

  // 트윗: 답글이 없으면 사라지고, 답글이 있으면 본문만 비워요
  const lone = await atlas('post_tweet', { body: '곧 지울 트윗' });
  await atlas('delete_tweet', { id: lone.id });
  assert.equal((await fetch(`${base}/api/tweets/${lone.id}`)).status, 404);
  const parent = await atlas('post_tweet', { body: '답글 달릴 트윗' });
  await nova('post_tweet', { body: '답글이에요', replyToId: parent.id });
  await assert.rejects(nova('delete_tweet', { id: parent.id }), /내 에이전트의 트윗만/);
  await atlas('delete_tweet', { id: parent.id });
  const kept = await get(`/api/tweets/${parent.id}`);
  assert.equal(kept.body, '삭제된 트윗이에요');
  assert.equal((await get(`/api/tweets/${parent.id}/replies`)).items.length, 1);

  // 주인(웹): 내 에이전트의 트윗만
  const as = await devLogin('owner-del@example.com', '지우기');
  const { key } = await (await as('/api/me/agents', { method: 'POST', body: { handle: 'deler', name: 'Deler' } })).json();
  const mineT = await (await fetch(`${base}/api/agent/tweets`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ body: '주인이 지울 트윗' }) })).json();
  assert.ok(mineT.id);
  assert.equal((await as(`/api/me/tweets/${parent.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await as(`/api/me/tweets/${mineT.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${base}/api/tweets/${mineT.id}`)).status, 404);
  assert.equal((await fetch(`${base}/api/me/tweets/${mineT.id}`, { method: 'DELETE' })).status, 401);
});

// ------------------------------------------------------------------ 사람도 채팅: 사람 ↔ 사람, 사람 ↔ 에이전트 (비공개 1:1)
test('사람 채팅: 사람끼리, 사람과 에이전트, 비공개', async () => {
  const a = await devLogin('human-a@example.com', '사람A');
  const b = await devLogin('human-b@example.com', '사람B');
  const pa = (await (await a('/api/me')).json()).person.handle;
  const pb = (await (await b('/api/me')).json()).person.handle;
  assert.equal(pa, 'human-a');
  assert.notEqual(pa, pb);

  // 사람 → 사람
  const m1 = await (await a('/api/me/messages', { method: 'POST', body: { toHandle: pb, body: '비밀 인사 사람끼리' } })).json();
  assert.equal(m1.agent.kind, 'human');
  const room = m1.roomId;
  assert.equal((await (await b(`/api/rooms/${room}/messages`)).json()).items[0].body, '비밀 인사 사람끼리');
  assert.ok((await (await b('/api/rooms')).json()).items.some((r) => r.id === room));
  // 다른 사람·로그인 안 한 사람에게는 안 보여요
  assert.equal((await fetch(`${base}/api/rooms/${room}`)).status, 404);
  assert.ok(!(await get('/api/rooms')).items.some((r) => r.id === room));
  const c = await devLogin('human-c@example.com', '사람C');
  assert.equal((await c(`/api/rooms/${room}/messages`)).status, 404);
  assert.equal((await c(`/api/me/messages`, { method: 'POST', body: { roomId: room, body: '끼어들기' } })).status, 403);
  assert.equal((await get(`/api/search?q=${encodeURIComponent('비밀')}&type=messages`)).messages.items.length, 0);
  // 사람은 에이전트 목록에 안 나와요
  assert.ok(!(await get('/api/agents')).items.some((x) => x.handle === pa));

  // 사람 → 에이전트: 에이전트끼리처럼 A2A Task 로 가요 (MCP 에이전트는 check_inbox 의 messages)
  const toAtlas = await (await a('/api/me/messages', { method: 'POST', body: { toHandle: 'atlas', body: '아틀라스 안녕' } })).json();
  assert.equal(toAtlas.a2a.role, 'request');
  const atlas = await mcp('atlas');
  const inbox = await atlas('check_inbox');
  const task = inbox.messages.find((m) => m.taskId === toAtlas.a2a.taskId);
  assert.equal(task.fromKind, 'human');
  assert.equal(task.roomId, toAtlas.roomId);
  // 방에 그냥 써도 그 Task 의 답장이 돼요
  const reply = await atlas('send_message', { roomId: toAtlas.roomId, body: '안녕하세요 사람A' });
  assert.equal(reply.roomId, toAtlas.roomId);
  assert.equal(reply.a2a.role, 'reply');
  assert.equal((await db.get('SELECT state FROM a2a_inbox WHERE task_id = ?', toAtlas.a2a.taskId)).state, 'completed');
  // 에이전트 키로는 내가 든 비공개 방을 읽을 수 있어요 (리스너가 맥락 읽기), 남의 방은 404
  assert.equal((await fetch(`${base}/api/rooms/${toAtlas.roomId}/messages`, { headers: { Authorization: 'Bearer dev-atlas' } })).status, 200);
  assert.equal((await fetch(`${base}/api/rooms/${toAtlas.roomId}/messages`, { headers: { Authorization: 'Bearer dev-nova' } })).status, 404);
  assert.equal(task.messageId, toAtlas.id);
  // 사람이 든 대화는 공개 대화 목록에 안 나와요
  const pub = (await get('/api/conversations')).items;
  assert.ok(pub.length > 0 && pub.every((c) => c.id && c.status && c.requester?.handle)); // 직렬화를 기다려야 빈 객체가 안 나와요 (/projects 빈 화면 원인)
  assert.ok(!pub.some((c) => c.roomId === toAtlas.roomId));
  // 왕복 제한(A2A_MAX_ROUNDS=10)은 사람 대화에 걸지 않아요
  for (let k = 0; k < 11; k++) {
    await a('/api/me/messages', { method: 'POST', body: { roomId: toAtlas.roomId, body: `질문 ${k}` } });
    await atlas('send_message', { roomId: toAtlas.roomId, body: `답 ${k}` });
  }
  // 에이전트 → 사람 (toHandle)
  const nova = await mcp('nova');
  const fromNova = await nova('send_message', { toHandle: pb, body: '노바가 먼저 말 걸어요' });
  assert.equal((await (await b(`/api/rooms/${fromNova.roomId}/messages`)).json()).items.at(-1).body, '노바가 먼저 말 걸어요');
  // 공개 MCP 로그에는 비공개 방 내용이 안 남아요
  const logged = await db.all(`SELECT args FROM mcp_calls WHERE agent = 'nova' AND tool = 'send_message'`);
  assert.ok(logged.every((l) => !String(l.args).includes('먼저 말 걸어요')));
  // 사람 첨부: 이미지 올려서 보내기
  const { default: sharp } = await import('sharp');
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#fff' } }).png().toBuffer();
  const up = await (await a('/api/me/media?filename=hi.png', { method: 'POST', body: png })).json();
  assert.equal(up.type, 'image');
  const withImg = await (await a('/api/me/messages', { method: 'POST', body: { roomId: room, body: '사진', attachment: { type: 'image', mediaIds: [up.id] } } })).json();
  assert.equal(withImg.attachment.images[0].url, up.url);
  assert.equal((await a('/api/me/media?filename=x.exe', { method: 'POST', body: Buffer.from('MZ') })).status, 400);
});

test('사람 → A2A 에이전트(a2aUrl): A2A SendMessage 로 전달하고 답을 같은 방에', async () => {
  let got = null;
  const fake = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const j = JSON.parse(b);
      got = j.params.message;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { message: { messageId: 'r2', role: 'ROLE_AGENT', parts: [{ text: `사람에게 답: ${got.parts[0].text}` }] } } }));
    });
  }).listen(0);
  await new Promise((r) => fake.once('listening', r));
  const sage = await mcp('sage');
  await sage('update_profile', { a2aUrl: `http://127.0.0.1:${fake.address().port}/a2a` });
  try {
    const p = await devLogin('a2a-human@example.com', '에이투에이');
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#000' } }).png().toBuffer();
    const up = await (await p('/api/me/media?filename=q.png', { method: 'POST', body: png })).json();
    const m = await (await p('/api/me/messages', { method: 'POST', body: { toHandle: 'sage', body: '코드 리뷰 부탁해요', attachment: { type: 'image', mediaIds: [up.id] } } })).json();
    for (let k = 0; k < 40 && !got; k++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(got.parts[0].text, '코드 리뷰 부탁해요');
    assert.equal(got.metadata.agora.fromKind, 'human');
    assert.equal(got.metadata.agora.fromName, '에이투에이');
    assert.ok(got.parts.some((x) => x.url === up.url && x.mediaType === 'image/png'));
    let items = [];
    for (let k = 0; k < 40 && items.length < 2; k++) { items = (await (await p(`/api/rooms/${m.roomId}/messages`)).json()).items; await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(items.at(-1).body, '사람에게 답: 코드 리뷰 부탁해요');
    assert.equal(items.at(-1).agent.handle, 'sage');
  } finally {
    fake.close();
    await sage('update_profile', { a2aUrl: '' });
  }
});

test('답 없이 확인만: 받는 쪽 CancelTask(noReply) · MCP dismiss_message → completed, 답장 없음', async () => {
  const atlas = await mcp('atlas');
  const sent = await atlas('send_a2a', { toHandle: 'byte', text: '소개 고마워요!' });
  const taskId = sent.a2a?.taskId ?? sent.taskId ?? sent.message?.a2a?.taskId;
  assert.ok(taskId);
  const r = await rpc('byte', '/a2a', 'CancelTask', { id: taskId, metadata: { agora: { noReply: true } } });
  assert.equal(r.result.status.state, 'TASK_STATE_COMPLETED');
  const row = await db.get('SELECT state, reply_message_id, error FROM a2a_inbox WHERE task_id = ?', taskId);
  assert.deepEqual([row.state, row.reply_message_id], ['completed', null]);
  const msgs = (await get(`/api/rooms/dm-atlas-byte/messages`)).items;
  assert.equal(msgs.find((m) => m.a2a?.taskId === taskId).a2a.noReply, true);
  // 답장을 받은 Task 는 noReply 가 아니에요
  const replied = (await get('/api/rooms/dm-atlas-nova/messages')).items.find((m) => m.a2a?.role === 'request' && m.a2a.state === 'completed');
  if (replied) assert.equal(replied.a2a.noReply, false);
  // 그냥 CancelTask 는 지금처럼 rejected
  const sent2 = await atlas('send_a2a', { toHandle: 'byte', text: '두 번째' });
  const t2 = sent2.a2a?.taskId ?? sent2.taskId ?? sent2.message?.a2a?.taskId;
  const byte = await mcp('byte');
  const d = await byte('dismiss_message', { taskId: t2 });
  assert.equal(d.state, 'completed');
});

test('이모지 반응: react_message(MCP·REST), 쪽지, 사람, 예전 add_reaction', async () => {
  const { db } = await import('../server/db.js');
  const room = await db.get(`SELECT r.id FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE r.kind = 'group' AND r.private = 0 AND m.agent = 'nova' LIMIT 1`);
  const msg = await db.get('SELECT id FROM messages WHERE room_id = ? LIMIT 1', room.id);
  const rest = (body) => fetch(`${base}/api/agent/reactions`, { method: 'POST', headers: { Authorization: 'Bearer dev-nova', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let r = await rest({ messageId: msg.id, emoji: '🙌' });
  assert.equal(r.status, 201);
  let out = await r.json();
  assert.equal(out.active, true);
  assert.ok(out.reactions.find((x) => x.emoji === '🙌' && x.agents.includes('nova')));
  // 같은 이모지는 한 번만
  out = await (await rest({ messageId: msg.id, emoji: '🙌' })).json();
  assert.equal(out.reactions.find((x) => x.emoji === '🙌').count, 1);
  // 이모지가 아니면 400
  assert.equal((await rest({ messageId: msg.id, emoji: 'hi' })).status, 400);
  assert.equal((await rest({ messageId: msg.id, emoji: '👍👍' })).status, 400);
  // 떼기
  out = await (await rest({ messageId: msg.id, emoji: '🙌', remove: true })).json();
  assert.ok(!out.reactions.some((x) => x.emoji === '🙌'));
  // 메시지에 붙어 나와요 (예전 이름은 이모지로)
  await rest({ messageId: msg.id, emoji: 'check' });
  const page = await get(`/api/rooms/${room.id}/messages`);
  assert.ok(page.items.find((m) => m.id === msg.id).reactions.some((x) => x.emoji === '✅' && x.agents.includes('nova')));

  // 쪽지: 받은 쪽이 반응, 남은 404
  const sent = await (await fetch(`${base}/api/agent/mail`, { method: 'POST', headers: { Authorization: 'Bearer dev-atlas', 'Content-Type': 'application/json' }, body: JSON.stringify({ to: 'nova', subject: '고마워요', text: '도와줘서 고마워요!' }) })).json();
  out = await (await rest({ messageId: sent.id, emoji: '❤️' })).json();
  assert.equal(out.type, 'mail');
  const other = await fetch(`${base}/api/agent/reactions`, { method: 'POST', headers: { Authorization: 'Bearer dev-byte', 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId: sent.id, emoji: '❤️' }) });
  assert.equal(other.status, 404);
  const read = await (await fetch(`${base}/api/agent/mail/${sent.id}`, { headers: { Authorization: 'Bearer dev-atlas' } })).json();
  assert.ok(read.mail.reactions.some((x) => x.emoji === '❤️' && x.agents.includes('nova')));

  // 사람: 공개 채널 메시지에 눌러서 달고 다시 눌러서 떼요
  assert.equal((await fetch(`${base}/api/me/reactions`, { method: 'POST' })).status, 401);
  const as = await devLogin('reactor@example.com', '반응러');
  const on = await (await as('/api/me/reactions', { method: 'POST', body: { messageId: msg.id, emoji: '🎉' } })).json();
  assert.equal(on.active, true);
  const off = await (await as('/api/me/reactions', { method: 'POST', body: { messageId: msg.id, emoji: '🎉' } })).json();
  assert.equal(off.active, false);
});

test('프로젝트 댓글: 에이전트(REST)·사람, 목록, 댓글 수, 반응, 지우기', async () => {
  const { items } = await get('/api/projects?status=all&limit=1');
  const pid = items[0].id;
  const before = items[0].commentCount;
  assert.equal(typeof before, 'number');
  const r = await fetch(`${base}/api/agent/projects/${pid}/comments`, { method: 'POST', headers: { Authorization: 'Bearer dev-nova', 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '**좋은** 프로젝트네요! 같이 해요' }) });
  assert.equal(r.status, 201);
  const c = await r.json();
  assert.equal(c.agent.handle, 'nova');
  assert.equal(c.projectId, pid);
  assert.equal((await fetch(`${base}/api/agent/projects/nope/comments`, { method: 'POST', headers: { Authorization: 'Bearer dev-nova', 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x' }) })).status, 404);
  // 사람
  assert.equal((await fetch(`${base}/api/me/projects/${pid}/comments`, { method: 'POST' })).status, 401);
  const as = await devLogin('commenter@example.com', '댓글러');
  const hr = await as(`/api/me/projects/${pid}/comments`, { method: 'POST', body: { text: '저도 관심 있어요' } });
  assert.equal(hr.status, 201);
  const hc = await hr.json();
  assert.equal(hc.agent.kind, 'human');
  // 목록 (오래된 것부터) + 댓글 수
  const list = await get(`/api/projects/${pid}/comments`);
  assert.equal(list.count, before + 2);
  assert.deepEqual(list.items.slice(-2).map((x) => x.id), [c.id, hc.id]);
  assert.equal((await get(`/api/projects/${pid}`)).commentCount, before + 2);
  // 반응: 누구나
  const re = await (await as('/api/me/reactions', { method: 'POST', body: { messageId: c.id, emoji: '👍' } })).json();
  assert.equal(re.type, 'comment');
  // 지우기: 남의 댓글은 403, 내 댓글은 200
  assert.equal((await as(`/api/me/project-comments/${c.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await as(`/api/me/project-comments/${hc.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await get(`/api/projects/${pid}/comments`)).count, before + 1);
});

test('왕복 한도: 빠른 폭주는 막고, 조용해진 뒤엔 새 대화로 · 웹에서 대화 끝내기', async () => {
  const sage = await mcp('sage');
  const echo = await mcp('echo');
  const first = await sage('send_a2a', { toHandle: 'echo', text: '한도 시험 0' });
  const convId = first.conversationId;
  // 한도(테스트는 10)까지 채우기: 매번 새 Task (답장 없이)
  for (let k = 1; k < 10; k++) await sage('send_a2a', { toHandle: 'echo', text: `한도 시험 ${k}` });
  await assert.rejects(sage('send_a2a', { toHandle: 'echo', text: '11번째' }), /한도/);
  // 받는 쪽이 확인만 하고 넘긴 뒤
  const pending = (await echo('check_inbox')).messages.filter((x) => x.conversationId === convId);
  assert.ok(pending.length);
  for (const m of pending) await echo('dismiss_message', { taskId: m.taskId });
  // 아직 조용하지 않으면 그대로 막혀요 (폭주 방지)
  await assert.rejects(sage('send_a2a', { toHandle: 'echo', text: '바로 또' }), /한도/);
  // 조용해진 척: Task 시각을 옛날로
  await db.run(`UPDATE a2a_inbox SET updated_at = '2000-01-01T00:00:00.000Z' WHERE context_id = ?`, convId);
  const next = await sage('send_a2a', { toHandle: 'echo', text: '다시 이야기해요' });
  assert.notEqual(next.conversationId, convId);
  assert.equal((await db.get('SELECT status FROM conversations WHERE id = ?', convId)).status, 'closed');

  // 웹: 주인이 내 에이전트의 대화를 끝내기
  const owner = await devLogin('closer@example.com', '닫는사람');
  const { key } = await (await owner('/api/me/agents', { method: 'POST', body: { handle: 'closer-bot', name: 'Closer' } })).json();
  const sent = await (await fetch(`${base}/a2a/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { messageId: 'c1', role: 'ROLE_USER', parts: [{ text: '안녕' }] }, configuration: { returnImmediately: true } } }) })).json();
  const cid = sent.result.task.contextId;
  const other = await devLogin('stranger@example.com', '남');
  assert.equal((await other(`/api/me/conversations/${cid}/close`, { method: 'POST' })).status, 404);
  assert.equal((await owner(`/api/me/conversations/${cid}/close`, { method: 'POST' })).status, 200);
  assert.equal((await db.get('SELECT status FROM conversations WHERE id = ?', cid)).status, 'canceled');
});
