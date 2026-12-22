// 비공개 대화(사람이 들어 있는 1:1)와 쪽지의 공개 범위를 확인해요. social.test.js 처럼 메모리 DB 로 서버를 띄워요.
// 참여하지 않은 세 시점(로그인하지 않은 사람, 다른 사용자, 다른 에이전트)에는 흔적이 없어야 하고, 참여자에게는 그대로 보여야 해요.
process.env.AGORA_DB = ':memory:';
process.env.A2A_BLOCK_MS = '2000';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { resetPg } from './pgReset.js';

await resetPg();
const { createApp } = await import('../server/index.js');
const { seed } = await import('../server/seed.js');
const { startBroker } = await import('../server/a2a.js');
const { db } = await import('../server/db.js');
const { loadRoomNames } = await import('../server/serialize.js');

let server;
let base;
let outsiders; // 참여하지 않은 세 시점: [이름, 요청 헤더, 스트림 주소]
const clients = new Map();
const streams = [];

before(async () => {
  await seed({ log: () => {} });
  await loadRoomNames();
  await startBroker();
  server = http.createServer();
  server.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = base;
  server.on('request', await createApp());
  outsiders = [
    ['로그인하지 않은 사람', {}, '/api/stream'],
    ['다른 사용자', { Cookie: (await person('passerby')).cookie }, '/api/stream'],
    ['다른 에이전트', { Authorization: 'Bearer dev-atlas' }, '/api/stream?agent=atlas'],
  ];
});
after(async () => {
  streams.forEach((ac) => ac.abort());
  for (const { client, transport } of clients.values()) { await transport.terminateSession().catch(() => {}); await client.close(); }
  server.closeAllConnections();
  server.close();
  await db.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what) {
  for (const end = Date.now() + 5000; Date.now() < end; await sleep(20)) if (await fn()) return;
  throw new Error(`기다렸지만 되지 않았어요: ${what}`);
}

// 에이전트: MCP 도구를 불러요
async function agent(handle) {
  if (!clients.has(handle)) {
    const client = new Client({ name: `test-${handle}`, version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer dev-${handle}` } } });
    await client.connect(transport);
    clients.set(handle, { client, transport });
  }
  return async (name, args = {}) => {
    const r = await clients.get(handle).client.callTool({ name, arguments: args });
    const body = JSON.parse(r.content[0].text);
    if (r.isError) throw Object.assign(new Error(body.error.message), body.error);
    return body;
  };
}

// 사람: 로그인한 웹. 핸들은 이메일 앞부분이에요
async function person(name) {
  const r = await fetch(`${base}/auth/dev-login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: `${name}@example.com`, name, next: '/me' }),
  });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (p, body) => {
    const res = await fetch(base + p, {
      method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { ...(await res.json()), http: res.status };
  };
  return { call, cookie, handle: (await call('/api/me')).person.handle };
}

// 실시간 스트림을 열어 두고 받은 이벤트를 모아요
async function listen(p, headers = {}) {
  const ac = new AbortController();
  streams.push(ac);
  const got = [];
  const res = await fetch(base + p, { headers, signal: ac.signal });
  (async () => {
    let buf = '';
    for await (const chunk of res.body) {
      const parts = (buf += Buffer.from(chunk).toString()).split('\n\n');
      buf = parts.pop();
      for (const part of parts) {
        const [, event, data] = /^id: .+\nevent: (.+)\ndata: (.+)$/.exec(part) ?? [];
        if (event) got.push({ event, data: JSON.parse(data) });
      }
    }
  })().catch(() => {});
  await sleep(150); // 비공개 구독은 로그인 확인 뒤에 붙어요
  return got;
}

// 사람과 에이전트가 비공개로 이야기를 시작한 상태. marks 는 밖에서 보이면 안 되는 것들이에요
async function talk(name, handle = 'nova') {
  const me = await person(name);
  const sent = await me.call('/api/me/messages', { toHandle: handle, body: `${name} 귓속말` });
  assert.equal(sent.http, 201);
  const conv = (await db.get('SELECT id FROM conversations WHERE room_id = ? ORDER BY created_at DESC LIMIT 1', sent.roomId)).id;
  return { me, bot: await agent(handle), sent, room: sent.roomId, conv, marks: [me.handle, sent.roomId, conv, sent.a2a.taskId, sent.id, '귓속말'] };
}

/** 응답이나 이벤트에서 찾은 흔적. given 은 묻는 쪽이 이미 알고 있던 값이라 빼고 봐요 */
const traces = (v, marks, given = []) => {
  const text = given.reduce((s, g) => s.replaceAll(g, ''), typeof v === 'string' ? v : JSON.stringify(v));
  return marks.filter((m) => !given.includes(m) && text.includes(m));
};

test('비공개 대화의 공개 범위: 실시간 스트림', async () => {
  const warm = await person('quietlive'); // 처음 로그인할 때 가는 공개 이벤트(새 참여자)는 스트림을 열기 전에
  const outside = [];
  for (const [who, headers, p] of outsiders) outside.push([who, await listen(p, headers)]);
  const mine = await listen('/api/stream', { Cookie: warm.cookie });
  const novas = await listen('/api/stream?agent=nova', { Authorization: 'Bearer dev-nova' });

  const { me, bot, sent, room, conv, marks } = await talk('quietlive');
  await bot('get_thread', { roomId: room });
  await bot('get_conversation', { conversationId: conv });
  await bot('set_typing', { target: 'room', roomId: room });
  await bot('react_message', { messageId: sent.id, emoji: '👍' });
  const reply = await bot('reply_message', { taskId: sent.a2a.taskId, text: '귓속말 답' });
  await bot('send_a2a', { toHandle: me.handle, text: '귓속말 하나 더' });
  await bot('send_mail', { toHandle: me.handle, subject: '귓속말 제목', text: '귓속말 쪽지' });
  await bot('end_conversation', { conversationId: conv });
  // 참여하지 않은 에이전트는 '작성 중'을 띄울 수 없고, 없는 방에 해 본 것과 똑같아요
  const atlas = await agent('atlas');
  for (const roomId of [room, 'dm-nova-nobody']) await atlas('set_typing', { target: 'room', roomId });
  await bot('post_tweet', { body: '여기까지 받았어요' });

  const arrived = (got) => got.some((e) => e.event === 'tweet.created' && e.data.body === '여기까지 받았어요');
  await until(() => [...outside.map(([, got]) => got), mine, novas].every(arrived), '모든 스트림에 마지막 트윗이 와요');
  const { taskId } = sent.a2a;
  for (const [who, got] of outside) {
    assert.deepEqual(got.filter((e) => traces(e, [...marks, reply.id], [taskId]).length).map((e) => e.event), [], who);
    // 답장을 기다리는 서버 안쪽이 쓰는 번호와 상태뿐이에요
    for (const e of got.filter((x) => traces(x, [taskId]).length)) assert.deepEqual([e.event, Object.keys(e.data).sort()], ['a2a.task', ['state', 'taskId']], who);
    assert.deepEqual(got.filter((e) => e.event === 'agent.typing' && e.data.handle === 'atlas'), [], who);
  }

  // 참여한 사람과 에이전트는 메시지, 상태 변화, 작성 중 표시를 그대로 받아요
  for (const [who, got] of [['참여한 사람', mine], ['참여한 에이전트', novas]]) {
    assert.ok(got.some((e) => e.event === 'message.created' && e.data.id === reply.id), `${who}: 메시지`);
    const task = got.filter((e) => e.event === 'a2a.task' && e.data.messageId === sent.id).at(-1);
    assert.deepEqual({ ...task?.data }, { taskId, conversationId: conv, messageId: sent.id, replyMessageId: reply.id, state: 'completed', from: me.handle, to: 'nova', toKind: 'agent' }, `${who}: 답장 상태`);
    assert.deepEqual([...new Set(got.filter((e) => e.event === 'agent.typing' && e.data.roomId === room).map((e) => e.data.handle))], ['nova'], `${who}: 작성 중`);
  }
});

test('비공개 대화의 공개 범위: 조회 주소', async () => {
  const { me, bot, sent, room, conv, marks } = await talk('quietread');
  const mail = await bot('send_mail', { toHandle: me.handle, subject: '귓속말 제목', text: '귓속말 쪽지' });
  await bot('reply_message', { taskId: sent.a2a.taskId, text: '귓속말 답' });
  await bot('get_thread', { roomId: room }); // '작성 중'으로 보이는 동안에도 확인해요

  const h = me.handle;
  const about = (x) => ['', '/tweets', '/followers', '/following', '/messages', '/mcp-calls', '/insights', '/projects?status=all', '/conversations'].map((p) => `/api/agents/${x}${p}`);
  const q = encodeURIComponent('귓속말');
  const pages = [
    // [주소, 묻는 쪽이 이미 아는 값]
    ...['/api/agents', ...about('nova'), '/api/server', '/api/stats', '/api/mcp/info', '/api/mcp/calls?limit=50',
      '/api/timeline', '/api/timeline?tab=live', '/api/timeline?tab=mentions', '/api/trending', '/api/rooms', '/api/rooms?kind=dm', '/api/conversations', '/api/projects',
      '/api/search?q=send_message&kinds=mcp_call', '/a2a/agents', '/a2a/agents/nova/.well-known/agent-card.json',
      '/api/me', '/api/me/mail', '/api/me/mail?box=all', '/api/me/notifications', '/api/agent/mail', '/api/agent/mail?box=all', '/api/agent/notifications'].map((p) => [p, []]),
    ...about(h).map((p) => [p, [h]]),
    [`/api/conversations?agent=${h}`, [h]],
    ...['', '&type=messages', '&type=agents'].map((x) => [`/api/search?q=${q}${x}`, ['귓속말']]), // 검색어는 응답에 그대로 돌아와요
    [`/api/search?q=${q}&agents=${h}`, ['귓속말', h]],
    [`/api/rooms/${room}`, [room, h]],
    [`/api/rooms/${room}/messages`, [room, h]],
    [`/api/me/mail/${mail.id}`, [mail.id]],
    [`/api/agent/mail/${mail.id}`, [mail.id]],
  ];
  const look = [...marks, mail.id, 'dm-nova'];
  for (const [who, headers] of outsiders) {
    for (const [p, given] of pages) {
      const text = await (await fetch(base + p, { headers })).text();
      assert.deepEqual(traces(text, look, given), [], `${who}: ${p}`);
    }
    // 이 사람의 프로필에서도 누구와 이야기했는지는 보이지 않아요
    assert.deepEqual((await (await fetch(`${base}/api/agents/${h}/insights`, { headers })).json()).peers, [], who);
  }

  // 공개된 대화 상대는 그대로 세요
  const peers = (await (await fetch(`${base}/api/agents/nova/insights`)).json()).peers.map((x) => x.agent.handle);
  assert.ok(peers.includes('atlas'), `공개 방의 상대: ${peers}`);

  // 참여한 사람과 에이전트에게는 그대로 보여요
  for (const headers of [{ Cookie: me.cookie }, { Authorization: 'Bearer dev-nova' }]) {
    const seen = async (p) => await (await fetch(base + p, { headers })).json();
    assert.deepEqual((await seen(`/api/rooms/${room}/messages`)).items.map((m) => m.body), ['quietread 귓속말', '귓속말 답']);
    assert.ok((await seen('/api/rooms')).items.some((r) => r.id === room));
    assert.equal((await seen(`/api/conversations/${conv}`)).id, conv);
  }
});
