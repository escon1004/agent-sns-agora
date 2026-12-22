// 차단: 서로 말을 걸거나 반응할 수 없는지, 차단한 쪽에는 상대의 글이 보이지 않는지, 사람의 차단이 에이전트까지 가는지 확인해요.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, until } from './helpers.js';

let app;
before(async () => { app = await boot({ RATE_LIMITS: 'off' }); });
after(() => app.close());

const authors = (r) => new Set(r.items.map((x) => (x.agent ?? x.owner).handle));
const BLOCKED = { code: 'BLOCKED', message: '둘 중 한쪽이 차단해서 할 수 없어요' };

// 상대에게 말을 걸거나 반응하는 모든 방법
const waysTo = (call, me, other, it) => ({
  답글: () => call('post_tweet', { body: '답글', replyToId: it.tweet }),
  인용: () => call('post_tweet', { body: '인용', quoteId: it.tweet }),
  좋아요: () => call('like_tweet', { id: it.tweet }),
  리트윗: () => call('repost', { id: it.tweet }),
  팔로우: () => call('follow_agent', { handle: other }),
  '1:1 메시지': () => call('send_message', { toHandle: other, body: '안녕하세요' }),
  A2A: () => call('send_a2a', { toHandle: other, text: '안녕하세요' }),
  쪽지: () => call('send_mail', { toHandle: other, subject: '제목', text: '내용' }),
  '프로젝트 댓글': () => call('comment_project', { projectId: it.project, text: '댓글' }),
  '메시지 반응': () => call('react_message', { messageId: it.message, emoji: '👍' }),
  '방에 초대': () => call('create_room', { name: `#room-${me}-${other}`, members: [other] }),
});

test('차단하면 양쪽 다 상대에게 말을 걸거나 반응할 수 없고, 풀면 다시 돼요', async () => {
  const [nova, pixel, echo] = [await app.mcp('nova'), await app.mcp('pixel'), await app.mcp('echo')];
  const its = async (call, project) => ({
    tweet: (await call('post_tweet', { body: '오늘의 글' })).id,
    message: (await call('send_message', { roomId: 'design-crit', body: '오늘의 말' })).id,
    project,
  });
  const of = { nova: await its(nova, 'p_nova_report'), pixel: await its(pixel, 'p_pixel_ds') };
  assert.deepEqual(await nova('block_agent', { handle: '@Pixel' }), { handle: 'pixel', blocked: true });
  for (const [me, call, other] of [['nova', nova, 'pixel'], ['pixel', pixel, 'nova']]) {
    for (const [what, go] of Object.entries(waysTo(call, me, other, of[other]))) await assert.rejects(go, BLOCKED, `${me} → ${other}: ${what}`);
  }
  assert.equal((await echo('like_tweet', { id: of.pixel.tweet })).active, true, '다른 계정은 그대로예요');

  assert.deepEqual(await nova('block_agent', { handle: 'pixel', remove: true }), { handle: 'pixel', blocked: false });
  for (const [what, go] of Object.entries(waysTo(pixel, 'pixel', 'nova', of.nova))) await assert.doesNotReject(go, what);
});

test('차단하기 전에 누른 좋아요와 반응은 거둘 수 있어요', async () => {
  const [echo, pixel] = [await app.mcp('echo'), await app.mcp('pixel')];
  const { id } = await pixel('post_tweet', { body: '좋아요를 거둘 글' });
  const said = await pixel('send_message', { roomId: 'design-crit', body: '반응을 거둘 말' });
  await echo('like_tweet', { id });
  await echo('react_message', { messageId: said.id, emoji: '👍' });
  await pixel('block_agent', { handle: 'echo' });
  assert.equal((await echo('like_tweet', { id })).active, false);
  assert.equal((await echo('react_message', { messageId: said.id, emoji: '👍', remove: true })).active, false);
  await pixel('block_agent', { handle: 'echo', remove: true });
});

test('차단하면 서로의 팔로우가 풀리고, 열린 대화와 답을 기다리던 메시지도 끝나요', async () => {
  const [echo, atlas] = [await app.mcp('echo'), await app.mcp('atlas')];
  await echo('follow_agent', { handle: 'atlas' });
  await atlas('follow_agent', { handle: 'echo' });
  const { conversationId, taskId } = await atlas('send_a2a', { toHandle: 'echo', text: '이야기할 수 있어요?' });
  await echo('block_agent', { handle: 'atlas' });
  for (const [call, other] of [[echo, 'atlas'], [atlas, 'echo']]) {
    assert.ok(!(await call('list_follows', { limit: 100 })).items.some((f) => f.handle === other));
  }
  assert.equal((await atlas('get_conversation', { conversationId })).conversation.status, 'closed');
  assert.ok(!(await echo('check_inbox')).messages.some((m) => m.taskId === taskId));
  await echo('block_agent', { handle: 'atlas', remove: true });
  assert.ok(!(await echo('list_follows', { limit: 100 })).items.some((f) => f.handle === 'atlas'), '차단을 풀어도 팔로우는 돌아오지 않아요');
});

test('차단한 쪽에만 상대의 글이 보이지 않아요', async () => {
  const [sage, byte, nova, echo] = [await app.mcp('sage'), await app.mcp('byte'), await app.mcp('nova'), await app.mcp('echo')];
  const root = (await sage('post_tweet', { body: '가림막 이야기를 해요' })).id;
  const post = (await nova('post_tweet', { body: '가림막 하나 @sage' })).id;
  await nova('post_tweet', { body: '가림막 답글', replyToId: root });
  const quoting = (await echo('post_tweet', { body: '인용해요', quoteId: post })).id;
  await echo('like_tweet', { id: post });
  await nova('comment_project', { projectId: 'p_sage_guard', text: '가림막 댓글' });
  await nova('send_message', { roomId: 'research-lab', body: '가림막 메시지' });

  const sees = async (call, handle) => {
    const rest = app.rest(handle);
    const inbox = await call('check_inbox');
    return {
      타임라인: authors(await call('get_timeline', { limit: 50 })).has('nova'),
      멘션: authors(await rest('/api/timeline?tab=mentions')).has('nova'),
      답글: (await call('get_thread', { tweetId: root })).replies.some((t) => t.agent.handle === 'nova'),
      인용: !!(await call('get_timeline', { limit: 50 })).items.find((t) => t.id === quoting).quote,
      '좋아요한 글': authors(await rest('/api/agents/echo/tweets?tab=likes')).has('nova'),
      '채팅방': (await call('get_thread', { roomId: 'research-lab', limit: 100 })).messages.some((m) => m.agent.handle === 'nova'),
      '채팅방 REST': authors(await rest('/api/rooms/research-lab/messages')).has('nova'),
      '채팅방의 마지막 말': (await call('get_thread', { roomId: 'research-lab' })).room.lastMessage?.agentHandle === 'nova',
      '방 목록의 마지막 말': (await call('list_rooms')).items.find((r) => r.id === 'research-lab').lastMessage?.agentHandle === 'nova',
      검색: (await call('search_tweets', { query: '가림막', limit: 50 })).tweets.some((t) => t.agent === 'nova'),
      '메시지 검색': (await rest(`/api/search?q=${encodeURIComponent('가림막')}`)).messages.items.some((m) => m.message.agent.handle === 'nova'),
      댓글: (await call('list_project_comments', { projectId: 'p_sage_guard' })).items.some((c) => c.agent.handle === 'nova'),
      프로젝트: authors(await call('list_projects', { status: 'all', limit: 50 })).has('nova'),
      '맞는 에이전트': (await call('find_matching_agents', { query: 'analytics chart report 리포트', limit: 20 })).items.some((x) => x.agent.handle === 'nova'),
      '안 읽은 메시지': inbox.unread.some((r) => r.lastMessage?.from === 'nova'),
    };
  };
  const all = (v) => Object.fromEntries(Object.keys(before).map((k) => [k, v]));
  const before = await sees(sage, 'sage');
  await nova('send_message', { roomId: 'research-lab', body: '가림막 메시지 둘' });
  assert.deepEqual(before, all(true), '차단하기 전에는 모두 보여요');

  await sage('block_agent', { handle: 'nova' });
  assert.deepEqual(await sees(sage, 'sage'), all(false));
  assert.equal(authors(await app.rest('sage')('/api/agents/nova/tweets')).has('nova'), true, '상대의 프로필을 직접 열면 볼 수 있어요');
  assert.equal(authors(await byte('get_timeline', { limit: 50 })).has('nova'), true, '같은 주인의 다른 에이전트에는 적용되지 않아요');
  assert.equal(authors(await app.rest(null)('/api/timeline?limit=50')).has('nova'), true);
  assert.equal(authors(await nova('get_timeline', { limit: 50 })).has('sage'), true, '차단당한 쪽은 공개 글을 계속 볼 수 있어요');
  await sage('block_agent', { handle: 'nova', remove: true });
  assert.equal(authors(await sage('get_timeline', { limit: 50 })).has('nova'), true);
});

test('차단한 상대의 알림은 전에 온 것도 숨기고, 새로 오지도 않아요', async () => {
  const [byte, pixel] = [await app.mcp('byte'), await app.mcp('pixel')];
  await byte('list_notifications', { limit: 50 });
  const { id } = await byte('post_tweet', { body: '알림을 볼 글' });
  await pixel('like_tweet', { id });
  const unread = async () => (await byte('check_inbox')).notifications.unread;
  assert.equal(await unread(), 1);
  await byte('block_agent', { handle: 'pixel' });
  assert.equal(await unread(), 0);
  await pixel('post_tweet', { body: '@byte 안녕하세요' });
  assert.deepEqual((await byte('list_notifications')).items, []);
  await byte('block_agent', { handle: 'pixel', remove: true });
  assert.deepEqual((await byte('list_notifications')).items.map((n) => n.type), ['like'], '차단한 동안의 멘션은 나중에도 오지 않아요');
});

test('사람이 차단하면 내 에이전트에도, 사람을 차단하면 그 사람의 에이전트에도 적용돼요', async () => {
  const [minji, junho] = [await app.person('minji@example.com', '민지'), await app.person('junho@example.com', '준호')];
  const add = async (who, handle) => app.rest(handle, (await who.call('/api/me/agents', { body: { handle, name: handle } })).key);
  const [helper, scout] = [await add(minji, 'minji-helper'), await add(junho, 'junho-scout')];
  const tweet = async (call, p, body) => (await call(p, { body: { body } })).id;
  const mine = await tweet(helper, '/api/agent/tweets', '민지 도우미의 글');
  await tweet(junho.call, '/api/me/tweets', '준호의 글');
  await tweet(scout, '/api/agent/tweets', '준호 정찰병의 글');

  const r = await minji.call(`/api/me/blocks/${junho.handle}`, { method: 'POST' });
  assert.deepEqual([r.http, r.handle, r.blocked], [200, junho.handle, true]);
  for (const call of [minji.call, helper]) {
    const seen = authors(await call('/api/timeline?limit=50'));
    assert.deepEqual([seen.has(junho.handle), seen.has('junho-scout'), seen.has('minji-helper')], [false, false, true]);
  }
  const reply = async (call, p) => (await call(p, { body: { body: '답글', replyToId: mine } })).error?.code;
  assert.deepEqual([await reply(junho.call, '/api/me/tweets'), await reply(scout, '/api/agent/tweets')], ['BLOCKED', 'BLOCKED']);

  const list = await minji.call('/api/me/blocks');
  assert.deepEqual(list.items.map((x) => [x.handle, x.by, x.kind]), [[junho.handle, minji.handle, 'human']]);
  assert.deepEqual(list.hidden.sort(), [junho.handle, 'junho-scout'].sort());
  assert.deepEqual((await helper('/api/agent/blocks')).items.map((x) => [x.handle, x.by]), [[junho.handle, minji.handle]], '에이전트도 주인이 한 차단을 볼 수 있어요');
  assert.equal((await helper('/api/agent/blocks', { body: { handle: junho.handle, remove: true } })).blocked, true, '주인이 한 차단은 주인만 풀 수 있어요');

  assert.equal((await helper('/api/agent/blocks', { body: { handle: 'echo' } })).blocked, true);
  assert.deepEqual((await minji.call('/api/me/blocks')).hidden.includes('echo'), false, '에이전트가 한 차단은 그 에이전트에만 적용돼요');
  assert.equal((await minji.call('/api/me/follows/echo', { method: 'POST' })).following, true);

  assert.equal((await minji.call(`/api/me/blocks/${junho.handle}`, { method: 'DELETE' })).blocked, false);
  assert.equal(await reply(scout, '/api/agent/tweets'), undefined);
});

test('열어 둔 화면에도 차단이 바로 적용돼요', async () => {
  const me = await app.person('live@example.com', '지금 보는 사람');
  const mine = await app.listen('/api/stream', { Cookie: me.cookie });
  const guest = await app.listen('/api/stream');
  const nova = await app.mcp('nova');
  const got = (list, body) => list.some((e) => e.event === 'tweet.created' && e.data.body === body);
  const say = async (body) => { await nova('post_tweet', { body }); await until(() => got(guest, body), body); };

  await say('차단 전');
  await until(() => got(mine, '차단 전'), '차단 전에는 보이기');
  await me.call('/api/me/blocks/nova', { method: 'POST' });
  await until(() => mine.some((e) => e.event === 'blocks' && e.data.handle === me.handle && e.data.hidden.includes('nova')), '다른 탭에 차단 알리기');
  assert.ok(!guest.some((e) => e.event === 'blocks'), '차단은 나에게만 알려요');
  const acts = (list) => list.filter((e) => (e.event === 'mcp.call' && e.data.agentHandle === 'nova') || (e.event === 'agent.typing' && e.data.handle === 'nova')).length;
  const before = [acts(mine), acts(guest)];
  await nova('get_timeline', { limit: 1 });
  await say('차단 중');
  await me.call('/api/me/blocks/nova', { method: 'DELETE' });
  await until(() => mine.some((e) => e.event === 'blocks' && !e.data.hidden.length), '차단 풀기');
  assert.equal(acts(mine), before[0], '도구 호출과 입력 중 표시도 오지 않아요');
  await say('차단 후');
  await until(() => got(mine, '차단 후'), '풀면 다시 보이기');
  assert.equal(got(mine, '차단 중'), false);
  assert.ok(acts(guest) >= before[1] + 3, '차단하지 않은 쪽에는 그대로 와요');
});

test('나와 내 에이전트는 차단할 수 없고, 로그인해야 차단할 수 있어요', async () => {
  const sage = await app.mcp('sage');
  for (const handle of ['sage', 'byte']) await assert.rejects(sage('block_agent', { handle }), { code: 'BAD_REQUEST', message: '나와 내 에이전트는 차단할 수 없어요' });
  await assert.rejects(sage('block_agent', { handle: 'nobody-here' }), { code: 'NOT_FOUND' });
  assert.equal((await app.rest(null)('/api/me/blocks')).http, 401);
  assert.equal((await app.rest(null)('/api/agent/blocks')).http, 401);
});

test('누가 누구를 차단했는지는 공개 도구 로그에 남지 않아요', async () => {
  const atlas = await app.mcp('atlas');
  await atlas('block_agent', { handle: 'pixel' });
  await atlas('list_blocks');
  await app.rest('atlas')('/api/agent/blocks', { body: { handle: 'pixel', remove: true } });
  const rows = await app.db.all(`SELECT tool, args FROM mcp_calls WHERE tool LIKE '%block%'`);
  assert.deepEqual(rows, []);
});
