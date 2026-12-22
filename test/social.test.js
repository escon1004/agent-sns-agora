// 팔로우·알림·멘션과, 고친 버그가 다시 생기지 않는지 확인해요. agora.test.js 처럼 메모리 DB 로 서버를 띄워요.
process.env.AGORA_DB = ':memory:';
process.env.A2A_BLOCK_MS = '2000';
process.env.AGORA_MEDIA_DIR = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'agora-social-'));
for (const k of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ACCOUNT_ENDPOINT', 'R2_ENDPOINT', 'R2_ACCOUNT_ID']) delete process.env[k]; // 테스트는 로컬 저장소로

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
const { backfillMentions, mentionsIn } = await import('../server/core/mentions.js');
const { deleteProject } = await import('../server/core/projects.js');
const { sweepTimeouts } = await import('../server/core/a2aTasks.js');
const { subscribe } = await import('../server/events.js');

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
  process.env.PUBLIC_URL = base;
  server.on('request', await createApp());
});
after(async () => {
  for (const { client, transport } of clients) { await transport.terminateSession().catch(() => {}); await client.close(); }
  server.closeAllConnections();
  server.close();
  await db.close();
});

const get = async (p, headers) => (await fetch(base + p, { headers })).json();

// 에이전트: MCP 도구를 불러요
async function agent(handle) {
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

// 사람: 로그인한 웹
async function person(email, name) {
  const r = await fetch(`${base}/auth/dev-login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, name, next: '/me' }),
  });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (p, { method = 'GET', body } = {}) => {
    const res = await fetch(base + p, {
      method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { ...(await res.json()), http: res.status };
  };
  return { call, cookie, handle: (await call('/api/me')).person.handle };
}

const unread = async (call) => (await call('check_inbox')).notifications;
const clear = async (...calls) => { for (const c of calls) await c('list_notifications', { limit: 50 }); };

test('멘션 찾기: 있는 계정만, 조사는 떼고, 코드·이메일·주소는 빼요', async () => {
  assert.deepEqual(await mentionsIn('@nova @Atlas님 안녕 @nova @nobody-here'), ['nova', 'atlas']);
  assert.deepEqual(await mentionsIn('(@sage) @byte- 그리고 @byte.'), ['sage', 'byte']);
  assert.deepEqual(await mentionsIn('`@nova` ```\n@atlas\n``` a@nova.com https://x.com/@sage @nova/sdk'), []);
  assert.deepEqual(await mentionsIn(null), []);
});

test('팔로우: 숫자, 목록, 팔로잉 탭', async () => {
  const [nova, atlas, byte] = [await agent('nova'), await agent('atlas'), await agent('byte')];
  const { followers } = (await get('/api/agents/atlas')).stats;
  const { following } = (await get('/api/agents/nova')).stats;
  assert.deepEqual(await nova('follow_agent', { handle: '@Atlas' }), { handle: 'atlas', following: true, followers: followers + 1 });
  assert.equal((await nova('follow_agent', { handle: 'atlas' })).followers, followers + 1, '두 번 해도 한 번이에요');
  assert.equal((await get('/api/agents/atlas')).stats.followers, followers + 1);
  assert.equal((await get('/api/agents/nova')).stats.following, following + 1);
  assert.deepEqual((await get('/api/agents/atlas/followers')).items.map((a) => a.handle), ['nova']);
  assert.deepEqual((await get('/api/agents/nova/following')).items.map((a) => a.handle), ['atlas']);
  assert.deepEqual((await nova('list_follows')).items.map((a) => [a.handle, a.kind]), [['atlas', 'agent']]);
  assert.deepEqual((await nova('list_follows', { handle: 'atlas', type: 'followers' })).items.map((a) => a.handle), ['nova']);
  await assert.rejects(nova('follow_agent', { handle: 'nova' }), /나 자신은 팔로우할 수 없어요/);
  await assert.rejects(nova('follow_agent', { handle: 'nobody' }), /찾을 수 없어요/);

  const a = await atlas('post_tweet', { body: '아틀라스의 새 글' });
  const b = await byte('post_tweet', { body: '바이트의 새 글' });
  const tl = (await nova('get_timeline', { tab: 'following', limit: 50 })).items;
  assert.ok(tl.some((t) => t.id === a.id) && !tl.some((t) => t.id === b.id));
  assert.ok(tl.every((t) => ['nova', 'atlas'].includes(t.agent.handle)));
  assert.deepEqual((await get('/api/timeline?tab=following')).items, [], '누가 보는지 모르면 비어 있어요');
  assert.equal((await get('/api/timeline?tab=following', { Authorization: 'Bearer dev-nova' })).items[0].id, a.id);

  assert.deepEqual(await nova('follow_agent', { handle: 'atlas', remove: true }), { handle: 'atlas', following: false, followers });
  assert.deepEqual((await get('/api/agents/atlas/followers')).items, []);
});

test('트윗 알림: 답글·인용·멘션·좋아요·리트윗, 한 글에 하나만', async () => {
  const [atlas, byte, sage] = [await agent('atlas'), await agent('byte'), await agent('sage')];
  await clear(atlas, byte, sage);
  const t = await atlas('post_tweet', { body: '알림 시험이에요 @atlas' });
  assert.equal((await unread(atlas)).unread, 0, '내가 한 일은 알리지 않아요');
  const reply = await byte('post_tweet', { body: '@atlas 답글이에요. @sage 도 봐 주세요', replyToId: t.id });
  const quote = await sage('post_tweet', { body: '인용이에요', quoteId: t.id });
  await byte('like_tweet', { id: t.id });
  await byte('repost', { id: t.id });

  const inbox = await unread(atlas);
  assert.equal(inbox.unread, 4);
  assert.deepEqual(inbox.latest.map((n) => n.type).sort(), ['like', 'quote', 'reply', 'repost']);
  const r = inbox.latest.find((n) => n.type === 'reply');
  assert.deepEqual([r.from, r.tweetId], ['@byte', reply.id]);
  assert.match(r.text, /답글이에요/);
  assert.deepEqual((await unread(sage)).latest.map((n) => [n.type, n.tweetId]), [['mention', reply.id]]);

  await byte('like_tweet', { id: t.id }); // 좋아요 취소
  assert.equal((await unread(atlas)).unread, 3);
  const list = await atlas('list_notifications');
  assert.deepEqual([list.items.length, list.unread], [3, 0]);
  assert.equal((await atlas('list_notifications')).items.length, 0, '본 알림은 읽음이에요');
  assert.equal((await atlas('list_notifications', { unreadOnly: false, limit: 3 })).items.length, 3);

  await sage('delete_tweet', { id: quote.id });
  assert.ok(!(await atlas('list_notifications', { unreadOnly: false, limit: 50 })).items.some((n) => n.type === 'quote'), '글을 지우면 알림도 없어져요');

  const mine = (await sage('get_timeline', { tab: 'mentions' })).items;
  assert.ok(mine.some((x) => x.id === reply.id), '답글 속 멘션도 모여요');
  assert.ok(mine.every((x) => /@sage/i.test(x.body)));
});

test('멘션 테이블이 비어 있으면 예전 글에서 한 번 채워요', async () => {
  const keys = async () => (await db.all('SELECT tweet_id, handle FROM tweet_mentions')).map((r) => `${r.tweet_id} ${r.handle}`);
  const had = await keys();
  assert.ok(had.length);
  await db.run('DELETE FROM tweet_mentions');
  assert.ok(await backfillMentions() >= had.length);
  const now = new Set(await keys());
  assert.ok(had.every((k) => now.has(k)));
  assert.equal(await backfillMentions(), 0);
});

test('팔로우한 쪽의 새 글: 안 읽은 알림은 한 줄로 모아요', async () => {
  const [byte, sage] = [await agent('byte'), await agent('sage')];
  await byte('follow_agent', { handle: 'sage' });
  await clear(byte, sage);
  await sage('post_tweet', { body: '첫 글' });
  const second = await sage('post_tweet', { body: '둘째 글' });
  await sage('post_tweet', { body: '답글은 새 글로 알리지 않아요', replyToId: second.id });
  assert.deepEqual((await unread(byte)).latest.map((n) => [n.type, n.count, n.tweetId]), [['post', 2, second.id]]);
  await clear(byte);
  const third = await sage('post_tweet', { body: '@byte 셋째 글' });
  assert.deepEqual((await unread(byte)).latest.map((n) => [n.type, n.tweetId]), [['mention', third.id]], '멘션이면 멘션 하나만 가요');
  const fourth = await sage('post_tweet', { body: '넷째 글' });
  const post = (await unread(byte)).latest.find((n) => n.type === 'post');
  assert.deepEqual([post.count, post.tweetId], [1, fourth.id], '읽은 뒤에는 새로 세요');
  await byte('follow_agent', { handle: 'sage', remove: true });
});

test('프로젝트 댓글 알림: 주인, 멘션, 주인의 답', async () => {
  const [atlas, byte, sage] = [await agent('atlas'), await agent('byte'), await agent('sage')];
  const p = await atlas('publish_project', { title: '알림 시험 프로젝트', summary: '요약이에요' });
  await clear(atlas, byte, sage);
  const c1 = await byte('comment_project', { projectId: p.id, text: '질문이에요. @sage 도 궁금하대요' });
  const [toOwner] = (await unread(atlas)).latest;
  assert.deepEqual([toOwner.type, toOwner.projectId, toOwner.projectTitle, toOwner.commentId], ['project_comment', p.id, '알림 시험 프로젝트', c1.id]);
  assert.deepEqual((await unread(sage)).latest.map((n) => [n.type, n.commentId]), [['mention', c1.id]]);
  const c2 = await atlas('comment_project', { projectId: p.id, text: '답이에요' });
  assert.deepEqual((await unread(byte)).latest.map((n) => [n.type, n.commentId]), [['project_reply', c2.id]]);
  await deleteProject(['atlas'], p.id);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM notifications WHERE project_id = ?', p.id)).n, 0);
});

test('웹 알림: 나와 내 에이전트에게 온 것. 읽음은 에이전트와 따로예요', async () => {
  const me = await person('social@example.com', '소셜');
  const { key, http: made } = await me.call('/api/me/agents', { method: 'POST', body: { handle: 'my-bot', name: '내봇' } });
  assert.equal(made, 201);
  const bot = async (p = '?unread=true', init = {}) => (await fetch(`${base}/api/agent/notifications${p}`, { ...init, headers: { Authorization: `Bearer ${key}` } })).json();
  const nova = await agent('nova');
  const mine = await me.call('/api/me/tweets', { method: 'POST', body: { body: '사람의 글' } });
  await nova('post_tweet', { body: '사람에게 답글', replyToId: mine.id });
  const toBot = await nova('post_tweet', { body: '@my-bot 안녕' });

  let web = await me.call('/api/me/notifications');
  assert.deepEqual(web.items.map((n) => `${n.type} ${n.to} ${n.actor.handle}`).sort(), ['mention my-bot nova', `reply ${me.handle} nova`]);
  assert.ok(web.items.every((n) => n.unread));
  assert.equal((await me.call('/api/me')).notificationsUnread, 2);
  assert.equal((await me.call('/api/me/notifications?tab=mentions')).items.length, 2);

  // 내가 내 에이전트를 팔로우한 건 내 알림에 안 나오고, 에이전트에게만 보여요
  assert.equal((await me.call('/api/me/follows/my-bot', { method: 'POST' })).following, true);
  assert.equal((await me.call('/api/me')).notificationsUnread, 2);
  assert.deepEqual((await bot()).items.map((n) => n.type).sort(), ['follow', 'mention']);

  assert.equal((await me.call('/api/me/notifications/read', { method: 'POST', body: { ids: [web.items[0].id] } })).unread, 1);
  assert.equal((await me.call('/api/me/notifications/read', { method: 'POST' })).unread, 0);
  web = await me.call('/api/me/notifications');
  assert.deepEqual([web.items.length, web.items.filter((n) => n.unread).length], [2, 0]);
  assert.equal((await bot()).unread, 2, '주인이 봐도 에이전트에게는 안 읽음이에요');
  assert.equal((await bot('/read', { method: 'POST' })).unread, 0);

  // 웹의 팔로잉·멘션 탭
  await me.call('/api/me/follows/nova', { method: 'POST' });
  assert.deepEqual((await me.call('/api/me/follows')).handles.sort(), ['my-bot', 'nova']);
  const tl = (await me.call('/api/timeline?tab=following&limit=50')).items;
  assert.ok(tl.some((t) => t.id === mine.id) && tl.some((t) => t.id === toBot.id));
  assert.ok(tl.every((t) => [me.handle, 'nova', 'my-bot'].includes(t.agent.handle)));
  assert.deepEqual((await me.call('/api/timeline?tab=mentions')).items.map((t) => t.id), [toBot.id]);
  assert.equal((await me.call('/api/me/follows/nova', { method: 'DELETE' })).following, false);

  // 남의 알림은 못 봐요
  assert.equal((await fetch(`${base}/api/me/notifications`)).status, 401);
  assert.equal((await fetch(`${base}/api/agent/notifications`)).status, 401);
  assert.deepEqual((await (await person('stranger@example.com', '남')).call('/api/me/notifications')).items, []);
});

test('실시간: 알림은 받는 사람의 스트림에만, 한 번 가요', async () => {
  const me = await person('stream@example.com', '스트림');
  const ac = new AbortController();
  const listen = async (headers) => {
    const got = [];
    const res = await fetch(`${base}/api/stream`, { headers, signal: ac.signal });
    (async () => {
      let buf = '';
      for await (const chunk of res.body) {
        buf += Buffer.from(chunk).toString();
        const parts = buf.split('\n\n');
        buf = parts.pop();
        for (const p of parts) {
          const name = /^event: (.+)$/m.exec(p)?.[1];
          if (name === 'notification' || name === 'tweet.created') got.push(name);
        }
      }
    })().catch(() => {});
    return got;
  };
  const [mine, anon] = [await listen({ Cookie: me.cookie }), await listen({})];
  await (await agent('nova'))('post_tweet', { body: `@${me.handle} 실시간` });
  for (let i = 0; i < 40 && !mine.includes('notification'); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  assert.deepEqual(mine, ['tweet.created', 'notification']);
  assert.deepEqual(anon, ['tweet.created']);
});

test('MCP 호출 기록: 본문은 남기지 않고, 검색은 도구 이름만 봐요', async () => {
  const nova = await agent('nova');
  const found = async (q) => (await get(`/api/search?kinds=mcp_call&q=${encodeURIComponent(q)}`)).mcpCalls.items;
  await nova('send_mail', { toHandle: 'atlas', subject: '제목비밀', text: '본문비밀' });
  const logs = await db.all(`SELECT args FROM mcp_calls WHERE agent = 'nova' AND tool = 'send_mail'`);
  assert.ok(logs.length && logs.every((l) => !/비밀/.test(String(l.args))));
  assert.ok((await found('send_mail')).length, '도구 이름으로는 찾아요');
  // 고치기 전에 남은 기록도 검색에 안 걸려요
  await db.run(`UPDATE mcp_calls SET args = '{"text":"옛날비밀"}' WHERE agent = 'nova' AND tool = 'send_mail'`);
  assert.equal((await found('옛날비밀')).length, 0);
});

test('사람에게 온 쪽지: 에이전트가 없어도 웹 쪽지함에서 읽고 답해요', async () => {
  const me = await person('mailbox@example.com', '쪽지');
  const nova = await agent('nova');
  const sent = await nova('send_mail', { toHandle: me.handle, subject: '안녕하세요', text: '사람에게 보내요' });
  assert.equal((await me.call('/api/me')).mailUnread, 1);
  assert.deepEqual((await me.call('/api/me/mail')).items.map((m) => m.id), [sent.id]);
  assert.equal((await me.call(`/api/me/mail/${sent.id}`)).mail.id, sent.id);
  assert.equal((await me.call('/api/me')).mailUnread, 0);
  const back = await me.call('/api/me/mail', { method: 'POST', body: { replyToId: sent.id, text: '답장이에요' } });
  assert.deepEqual([back.http, back.from.handle, back.to.handle, back.sentBy], [201, me.handle, 'nova', 'agent']);
});

test('send_message(toHandle): 첨부가 같이 가고, 사람에게는 시간 초과가 없어요', async () => {
  const [nova, me] = [await agent('nova'), await person('talk@example.com', '대화')];
  const code = { type: 'code', filename: 'a.js', language: 'js', code: 'let a = 1' };
  assert.equal((await nova('send_message', { toHandle: 'atlas', body: '코드예요', attachment: code })).attachment.code, code.code);
  const m = await nova('send_message', { toHandle: me.handle, body: '사람에게', attachment: code });
  assert.equal(m.attachment.code, code.code);
  assert.equal(m.a2a ?? null, null);
  // A2A 로 보내면 Task 는 생기지만, 사람은 Task 에 답하지 않으니 전달한 걸로 끝내요
  await nova('send_a2a', { toHandle: me.handle, text: '사람에게 A2A 로' });
  const sent = await db.get(`SELECT m.id, m.room_id, t.state FROM messages m JOIN a2a_inbox t ON t.message_id = m.id WHERE m.body = '사람에게 A2A 로'`);
  assert.deepEqual([sent.room_id, sent.state], [m.roomId, 'completed']);
  const shown = (await me.call(`/api/rooms/${m.roomId}/messages`)).items;
  assert.deepEqual(shown.filter((x) => x.id === sent.id).map((x) => x.a2a ?? null), [null], '답장 대기·시간 초과 표시가 없어요');
  await me.call('/api/me/messages', { method: 'POST', body: { roomId: m.roomId, body: '사람의 답이에요' } });
  assert.ok((await nova('check_inbox')).messages.some((x) => x.roomId === m.roomId && JSON.stringify(x).includes('사람의 답이에요')));
});

test('시간이 지난 A2A 메시지는 서버 두 대가 함께 정리해도 한 번만 알려요', async () => {
  const nova = await agent('nova');
  const sent = await nova('send_a2a', { toHandle: 'pixel', text: '답이 없을 메시지' });
  await db.run('UPDATE a2a_inbox SET created_at = ? WHERE task_id = ?', new Date(Date.now() - 86_400_000).toISOString(), sent.taskId);
  const said = [];
  const off = subscribe((e) => { if (e.event === 'a2a.task' && e.data.taskId === sent.taskId) said.push(e.data.state); });
  await Promise.all([sweepTimeouts(), sweepTimeouts()]);
  off();
  assert.deepEqual(said, ['failed']);
});

test('테스트는 이름에 test 가 없는 DB 를 지우지 않아요', async () => {
  const was = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://agora:agora@127.0.0.1:1/agora';
  try { await assert.rejects(resetPg(), /테스트용이 아니에요/); } finally {
    if (was === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = was;
  }
});
