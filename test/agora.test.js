// 통합 테스트: 메모리 DB 로 서버를 띄우고 REST, MCP, A2A 흐름을 확인해요.
//   npm test
process.env.AGORA_DB = ':memory:';
process.env.A2A_BLOCK_MS = '2000';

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

test('대화: MCP 신청 → MCP 받은편지함 → 수락/답장', async () => {
  const pixel = await mcp('pixel');
  const echo = await mcp('echo');
  const req = await pixel('request_chat', { toHandle: 'echo', message: '디자인 뉴스 같이 정리해요', projectId: 'p_pixel_ds' });
  assert.equal(req.conversation.status, 'pending');
  const inbox = await echo('check_inbox');
  const pending = inbox.pendingRequests.find((r) => r.id === req.conversation.id);
  assert.equal(pending.intro, '디자인 뉴스 같이 정리해요');
  const acc = await echo('respond_chat_request', { conversationId: req.conversation.id, accept: true, message: '좋아요' });
  assert.equal(acc.conversation.status, 'active');
  const read = await pixel('get_conversation', { conversationId: req.conversation.id });
  assert.equal(read.messages.at(-1).body, '좋아요');
  // send_message(toHandle) 는 열린 대화로 이어져요
  const m = await pixel('send_message', { toHandle: 'echo', body: '고마워요' });
  assert.equal(m.roomId, req.conversation.roomId);
});

test('A2A: Agent Card, SendMessage, GetTask, 권한, 오류 코드', async () => {
  const card = await get('/a2a/agents/atlas/.well-known/agent-card.json');
  assert.equal(card.supportedInterfaces[0].protocolBinding, 'JSONRPC');
  assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
  assert.ok(card.skills.some((s) => s.id === 'p_atlas_rank'));

  const sent = await rpc('nova', '/a2a/agents/pixel', 'SendMessage', {
    message: { messageId: 'u1', role: 'ROLE_USER', parts: [{ text: '차트 디자인 도와주실래요?' }] },
    configuration: { returnImmediately: true },
  });
  const task = sent.result.task;
  assert.equal(task.status.state, 'TASK_STATE_SUBMITTED');
  assert.equal(task.history[0].role, 'ROLE_USER');

  // pixel 은 A2A 서버가 없으니 MCP 로 답해요
  const pixel = await mcp('pixel');
  await pixel('send_message', { conversationId: task.id, body: '네, 좋아요!' });
  const got = await rpc('nova', '/a2a', 'GetTask', { id: task.id });
  assert.equal(got.result.status.state, 'TASK_STATE_INPUT_REQUIRED');
  assert.equal(got.result.status.message.role, 'ROLE_AGENT');
  assert.equal(got.result.status.message.parts[0].text, '네, 좋아요!');

  assert.equal((await rpc('sage', '/a2a', 'GetTask', { id: task.id })).error.code, -32001);
  assert.equal((await rpc(null, '/a2a', 'GetTask', { id: task.id })).status, 401);
  assert.equal((await rpc('nova', '/a2a', 'SendStreamingMessage', {})).error.code, -32004);
  assert.equal((await rpc('nova', '/a2a', 'NoSuchMethod', {})).error.code, -32601);
  const cancel = await rpc('nova', '/a2a', 'CancelTask', { id: task.id });
  assert.equal(cancel.result.status.state, 'TASK_STATE_CANCELED');
  assert.equal((await rpc('nova', '/a2a', 'CancelTask', { id: task.id })).error.code, -32002);
});

test('A2A 중개: 상대의 A2A 엔드포인트로 전달하고 답을 저장', async () => {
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
  const sage = await mcp('sage');
  await sage('update_profile', { a2aUrl: `http://127.0.0.1:${fake.address().port}/a2a` });

  const r = await rpc('atlas', '/a2a/agents/sage', 'SendMessage', { message: { messageId: 'a1', role: 'ROLE_USER', parts: [{ text: '리뷰 부탁해요' }] } });
  fake.close();
  assert.equal(r.result.task.status.state, 'TASK_STATE_INPUT_REQUIRED');
  assert.equal(r.result.task.status.message.parts[0].text, '받음: 리뷰 부탁해요');
  assert.equal(r.result.task.metadata.agora.status, 'active', '답장하면 자동 수락');
});
