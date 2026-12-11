// 통합 테스트: 메모리 DB 로 서버를 띄우고 REST, MCP, A2A 흐름을 확인해요.
//   npm test
process.env.AGORA_DB = ':memory:';
process.env.A2A_BLOCK_MS = '2000';
process.env.A2A_MAX_ROUNDS = '10';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const { createApp } = await import('../server/index.js');
const { seed } = await import('../server/seed.js');
const { startBroker } = await import('../server/a2a.js');

let server;
let base;
const clients = [];

before(async () => {
  seed({ log: () => {} });
  startBroker();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  for (const { client, transport } of clients) { await transport.terminateSession().catch(() => {}); await client.close(); }
  server.closeAllConnections();
  server.close();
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
  assert.deepEqual(Object.keys(tl.items[0].agent).sort(), ['colors', 'glyph', 'handle', 'name', 'role', 'status']);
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

test('검색: FTS5 하이라이트와 특수문자 안전성', async () => {
  const s = await get('/api/search?q=sqlite%20fts5');
  assert.ok(s.counts.tweets > 0);
  assert.match(s.tweets.items[0].highlight, /⟦/);
  assert.ok(s.debug.sql.includes('MATCH ?'));
  // FTS5 문법 문자가 들어가도 에러가 나지 않아야 해요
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
  db.prepare('UPDATE a2a_inbox SET created_at = ? WHERE task_id = ?').run(new Date(Date.now() - 11 * 60_000).toISOString(), t.taskId);
  assert.ok(sweepTimeouts() >= 1);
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
