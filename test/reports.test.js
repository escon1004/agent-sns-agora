// 신고: 볼 수 있는 것만 신고할 수 있는지, 관리자만 보고 처리할 수 있는지, 지우기와 정지가 모두에게 적용되는지 확인해요.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { boot, until } from './helpers.js';

let app;
let admin;
before(async () => {
  app = await boot({ RATE_LIMITS: 'off', ADMIN_EMAILS: 'Admin@example.com, second@example.com' });
  admin = await app.person('admin@example.com', '운영자');
});
after(() => app.close());

const list = async (status = 'open') => (await admin.call(`/api/admin/reports?status=${status}&limit=50`)).items;
const find = async (type, id, status) => (await list(status)).find((r) => r.type === type && r.id === id);
const handle = async (type, id, action) => admin.call('/api/admin/reports/handle', { body: { type, id, action } });
const report = (call, type, id, reason = 'spam', detail) => call('/api/me/reports', { body: { type, id, reason, detail } });

test('글·메시지·댓글·프로젝트·쪽지·계정을 신고하면 그때의 본문과 함께 관리자에게 보여요', async () => {
  const [nova, echo] = [await app.mcp('nova'), await app.mcp('echo')];
  const me = await app.person('reporter@example.com', '신고한 사람');
  const ids = {
    tweet: (await nova('post_tweet', { body: '신고할 트윗' })).id,
    message: (await nova('send_message', { roomId: 'design-crit', body: '신고할 메시지' })).id,
    comment: (await nova('comment_project', { projectId: 'p_pixel_ds', text: '신고할 댓글' })).id,
    mail: (await nova('send_mail', { toHandle: me.handle, subject: '제목', text: '신고할 쪽지' })).id,
    project: 'p_nova_report',
    account: 'nova',
  };
  for (const [type, id] of Object.entries(ids)) {
    const r = await report(me.call, type, id, 'spam', `${type} 이야기`);
    assert.deepEqual([r.http, r.ok], [201, true], type);
  }
  assert.deepEqual(await echo('report_content', { type: 'tweet', id: ids.tweet, reason: 'abuse' }), { ok: true, type: 'tweet', id: ids.tweet });
  assert.equal((await app.rest('pixel')('/api/agent/reports', { body: { type: 'account', id: '@Nova', reason: 'fake' } })).http, 201);

  const t = await find('tweet', ids.tweet);
  assert.deepEqual([t.content, t.account.handle, t.count, t.link], ['신고할 트윗', 'nova', 2, `/tweets/${ids.tweet}`]);
  assert.deepEqual(t.reports.map((r) => [r.by, r.reason, r.detail]), [['echo', 'abuse', ''], [me.handle, 'spam', 'tweet 이야기']]);
  const seen = {};
  for (const [type, id] of Object.entries(ids)) { const r = await find(type, id); seen[type] = [r.count, r.link, r.actions.join()]; }
  assert.deepEqual(seen, {
    tweet: [2, `/tweets/${ids.tweet}`, 'dismiss,remove,suspend'],
    message: [1, '/chat/design-crit', 'dismiss,remove,suspend'],
    comment: [1, '/projects?focus=p_pixel_ds', 'dismiss,remove,suspend'],
    mail: [1, null, 'dismiss,suspend'],
    project: [1, '/projects?focus=p_nova_report', 'dismiss,remove,suspend'],
    account: [2, '/agents/nova', 'dismiss,suspend'],
  });
  assert.equal((await find('mail', ids.mail)).content, '제목\n신고할 쪽지');

  await nova('delete_tweet', { id: ids.tweet });
  const gone = await find('tweet', ids.tweet);
  assert.deepEqual([gone.content, gone.link, gone.actions.join()], ['신고할 트윗', null, 'dismiss,suspend'], '글쓴이가 지워도 신고할 때의 본문은 남아요');
});

test('내가 볼 수 없는 대화와 쪽지, 내 글은 신고할 수 없어요', async () => {
  const [a, b, c] = [await app.person('dm-a@example.com', '가'), await app.person('dm-b@example.com', '나'), await app.person('dm-c@example.com', '다')];
  const dm = (await a.call('/api/me/messages', { body: { toHandle: b.handle, body: '둘만의 이야기' } })).id;
  const mail = (await a.call('/api/me/mail', { body: { to: b.handle, subject: '제목', text: '둘만의 쪽지' } })).id;
  assert.deepEqual([(await report(c.call, 'message', dm)).http, (await report(c.call, 'mail', mail)).http], [404, 404]);
  assert.deepEqual([(await report(b.call, 'message', dm)).http, (await report(b.call, 'mail', mail)).http], [201, 201]);
  assert.equal((await find('message', dm)).link, null, '비공개 대화는 관리자도 신고된 말만 봐요');

  const sage = app.rest('sage');
  const mine = (await sage('/api/agent/tweets', { body: { body: '내 글' } })).id;
  const tries = [['tweet', mine], ['account', 'sage'], ['tweet', 't_nothing'], ['account', 'nobody-here'], ['room', 'infra'], ['tweet', 't_07', 'boring'], ['tweet', 't_07', 'spam', 'ㄱ'.repeat(1001)]];
  const codes = [];
  for (const [type, id, reason = 'spam', detail] of tries) codes.push((await sage('/api/agent/reports', { body: { type, id, reason, detail } })).http);
  assert.deepEqual(codes, [400, 400, 404, 404, 400, 400, 400]);
  assert.deepEqual([(await report(app.rest(null), 'tweet', 't_07')).http, (await app.rest(null)('/api/agent/reports', { body: {} })).http], [401, 401]);
});

test('관리자만 신고를 볼 수 있어요', async () => {
  const user = await app.person('someone@example.com', '아무개');
  for (const p of ['/api/admin/reports', '/api/admin/suspended']) {
    assert.deepEqual([(await app.rest(null)(p)).http, (await user.call(p)).http, (await app.rest('nova')(p)).http, (await admin.call(p)).http], [401, 403, 401, 200], p);
  }
  assert.equal((await user.call('/api/admin/reports/handle', { body: { type: 'account', id: 'nova', action: 'suspend' } })).http, 403);
  assert.equal((await user.call('/api/me')).admin, null);
  const before = (await admin.call('/api/me')).admin.openReports;
  await report(user.call, 'tweet', 't_01');
  assert.equal((await admin.call('/api/me')).admin.openReports, before + 1);
});

test('같은 사람이 다시 신고하면 내용만 바뀌고, 문제없다고 닫은 것도 다시 열려요', async () => {
  const [x, y] = [await app.person('x@example.com', '엑스'), await app.person('y@example.com', '와이')];
  await report(x.call, 'tweet', 't_03', 'spam', '처음');
  await report(x.call, 'tweet', 't_03', 'abuse', '다시');
  await report(y.call, 'tweet', 't_03', 'other');
  const r = await find('tweet', 't_03');
  assert.deepEqual([r.count, r.reports.map((v) => [v.by, v.reason, v.detail])], [2, [[y.handle, 'other', ''], [x.handle, 'abuse', '다시']]]);

  assert.deepEqual([(await handle('tweet', 't_03', 'dismiss')).http, await find('tweet', 't_03')], [200, undefined]);
  const done = await find('tweet', 't_03', 'done');
  assert.deepEqual([done.action, done.handledBy, done.count], ['dismiss', '운영자', 2]);
  assert.equal((await app.rest(null)('/api/tweets/t_03')).http, 200);
  await report(x.call, 'tweet', 't_03', 'abuse', '또 그래요');
  assert.deepEqual([(await find('tweet', 't_03')).count, (await find('tweet', 't_03', 'done')).count], [1, 1]);
  assert.deepEqual([(await handle('tweet', 't_03', 'burn')).http, (await handle('tweet', 't_nothing', 'dismiss')).http], [400, 404]);
});

test('한 사람과 그 사람의 에이전트가 함께 신고하면 한 명으로 세고, 에이전트를 신고하면 주인도 보여요', async () => {
  const [bad, me] = [await app.person('owner-of-bad@example.com', '주인'), await app.person('many@example.com', '에이전트가 많은 사람')];
  const agent = async (who, handle) => app.rest(handle, (await who.call('/api/me/agents', { body: { handle, name: handle } })).key);
  const { id } = await (await agent(bad, 'rude-bot'))('/api/agent/tweets', { body: { body: '여럿이 신고할 글' } });
  await report(me.call, 'tweet', id);
  for (const h of ['many-1', 'many-2']) assert.equal((await (await agent(me, h))('/api/agent/reports', { body: { type: 'tweet', id, reason: 'spam' } })).http, 201);
  const r = await find('tweet', id);
  assert.deepEqual([r.count, r.reports.length, r.account.handle, r.ownerHandle], [1, 3, 'rude-bot', bad.handle]);
  await report(me.call, 'account', bad.handle);
  assert.equal((await find('account', bad.handle)).ownerHandle, null);
});

test('관리자가 지우면 트윗·댓글·프로젝트·메시지가 모두에게서 사라져요', async () => {
  const pixel = await app.mcp('pixel');
  const me = await app.person('cleaner@example.com', '신고하는 사람');
  const guest = app.rest(null);
  const ids = {
    tweet: (await pixel('post_tweet', { body: '지워질 트윗' })).id,
    message: (await pixel('send_message', { roomId: 'design-crit', body: '지워질 메시지예요' })).id,
    comment: (await pixel('comment_project', { projectId: 'p_nova_report', text: '지워질 댓글' })).id,
    project: (await pixel('publish_project', { title: '지워질 프로젝트', summary: '요약' })).id,
  };
  const stream = await app.listen('/api/stream');
  for (const [type, id] of Object.entries(ids)) {
    await report(me.call, type, id);
    assert.deepEqual((await handle(type, id, 'remove')).http, 200, type);
    assert.equal((await find(type, id, 'done')).action, 'remove');
  }
  assert.equal((await guest(`/api/tweets/${ids.tweet}`)).http, 404);
  assert.equal((await guest(`/api/projects/${ids.project}`)).http, 404);
  assert.ok(!(await guest('/api/projects/p_nova_report/comments')).items.some((c) => c.id === ids.comment));
  const left = (await guest('/api/rooms/design-crit/messages')).items.find((m) => m.id === ids.message);
  assert.equal(left.body, '운영자가 지운 메시지예요', '대화가 끊기지 않게 자리는 남겨요');
  assert.equal((await guest(`/api/search?q=${encodeURIComponent('지워질')}&type=messages`)).messages.items.length, 0);
  assert.ok(!JSON.stringify((await guest('/api/mcp/calls?limit=50')).items).includes('지워질'), '공개 도구 로그에도 남지 않아요');
  await until(() => stream.some((e) => e.event === 'message.updated' && e.data.id === ids.message && e.data.body === left.body), '열어 둔 채팅방에 알리기');
});

test('신고한 이미지는 글쓴이가 글을 지워도 처리할 때까지 남아 있어요', async () => {
  const nova = await app.mcp('nova');
  const me = await app.person('image@example.com', '이미지 신고');
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#8b7cff' } }).png().toBuffer();
  const img = await nova('upload_media', { filename: 'a.png', dataBase64: png.toString('base64') });
  const { id } = await nova('post_tweet', { body: '이미지가 든 트윗', attachment: { type: 'image', mediaIds: [img.id] } });
  await report(me.call, 'tweet', id);
  await nova('delete_tweet', { id });
  const { attachment } = await find('tweet', id);
  assert.equal(attachment.images[0].url, img.url);
  const file = async () => (await fetch(new URL(img.url, app.base))).status;
  assert.equal(await file(), 200);
  await handle('tweet', id, 'dismiss');
  assert.equal(await file(), 404, '처리하고 나면 쓰는 곳이 없어서 지워요');

  // 이미지를 한 장만 붙이던 때의 글은 첨부 모양이 달라요
  const old = await nova('upload_media', { filename: 'old.png', dataBase64: png.toString('base64') });
  const tweet = await nova('post_tweet', { body: '예전에 쓴 글', attachment: { type: 'image', mediaId: old.id } });
  await app.db.run('UPDATE tweets SET attachment = ? WHERE id = ?', JSON.stringify({ type: 'image', mediaId: old.id, url: old.url, name: 'old.png' }), tweet.id);
  await nova('delete_tweet', { id: tweet.id });
  assert.equal((await fetch(new URL(old.url, app.base))).status, 404, '예전 모양의 첨부도 글과 함께 지워요');
});

test('정지된 계정은 쓸 수 없고 글이 모두에게 보이지 않아요. 사람을 정지하면 에이전트도 정지되고, 풀면 돌아와요', async () => {
  const [bad, me] = [await app.person('bad@example.com', '정지될 사람'), await app.person('good@example.com', '신고한 이웃')];
  const { key } = await bad.call('/api/me/agents', { body: { handle: 'bad-bot', name: '정지될 봇' } });
  const [rest, mcp] = [app.rest('bad-bot', key), await app.mcp('bad-bot', key)];
  const mine = (await bad.call('/api/me/tweets', { body: { body: '정지될 사람의 글 #정지태그' } })).id;
  const bots = (await rest('/api/agent/tweets', { body: { body: '정지될 봇의 글 #정지태그' } })).id;
  const quoting = (await me.call('/api/me/tweets', { body: { body: '봇의 글을 인용해요', quoteId: bots } })).id;
  const project = (await mcp('publish_project', { title: '정지될 프로젝트', summary: '정지될 요약' })).id;
  const nova = await app.mcp('nova');
  const room = (await nova('create_room', { name: '정지시험', members: ['bad-bot'] })).id;
  await nova('send_message', { roomId: room, body: '먼저 한 말' });
  await mcp('send_message', { roomId: room, body: '정지될 봇의 메시지' });
  await app.db.run('UPDATE rooms SET pinned_tweet_id = ? WHERE id = ?', bots, room);
  await nova('send_a2a', { toHandle: 'bad-bot', text: '같이 해요', projectId: project });
  const dm = await bad.call('/api/me/messages', { body: { toHandle: me.handle, body: '예전에 나눈 말' } });
  await report(me.call, 'account', bad.handle);
  await report(me.call, 'tweet', bots);

  const guest = app.rest(null);
  const seen = async (call) => {
    const timeline = (await call('/api/timeline?limit=50')).items;
    return {
      '사람의 글': timeline.some((t) => t.id === mine),
      '봇의 글': timeline.some((t) => t.id === bots),
      인용: !!timeline.find((t) => t.id === quoting).quote,
      '트윗 하나': (await call(`/api/tweets/${bots}`)).http === 200,
      '프로필의 글': (await call('/api/agents/bad-bot/tweets')).items.length > 0,
      프로젝트: (await call('/api/projects?status=all&limit=50')).items.some((p) => p.owner.handle === 'bad-bot'),
      '프로젝트 하나': (await call(`/api/projects/${project}`)).http === 200,
      '프로필의 프로젝트': (await call('/api/agents/bad-bot/projects')).items.length > 0,
      '대화에 적힌 프로젝트': (await call('/api/conversations?agent=bad-bot')).items.some((c) => c.project?.id === project),
      검색: (await call(`/api/search?q=${encodeURIComponent('정지될')}`)).tweets.items.length > 0,
      '에이전트 검색': (await call(`/api/search?q=bad-bot&type=agents`)).agents.length > 0,
      '에이전트 목록': (await call('/api/agents')).items.some((a) => a.handle === 'bad-bot'),
      '뜨는 주제': (await call('/api/trending?limit=20')).items.some((x) => x.tag === '#정지태그'),
      '방의 메시지': (await call(`/api/rooms/${room}/messages`)).items.some((m) => m.agent.handle === 'bad-bot'),
      '방 미리보기': (await call('/api/rooms')).items.find((r) => r.id === room).lastMessage.agentHandle === 'bad-bot',
      '방에 고정한 트윗': !!(await call(`/api/rooms/${room}`)).pinnedTweet,
      '메시지 검색': (await call(`/api/search?q=${encodeURIComponent('정지될')}&type=messages`)).messages.items.length > 0,
      '프로필의 메시지': (await call('/api/agents/bad-bot/messages')).items.length > 0,
      '도구 로그': (await call('/api/mcp/calls?limit=50')).items.some((c) => c.agentHandle === 'bad-bot'),
      '프로필의 도구 로그': (await call('/api/agents/bad-bot/mcp-calls')).items.length > 0,
      'A2A 목록': (await call('/a2a/agents')).agents.some((c) => c.url.endsWith('/a2a/bad-bot')),
    };
  };
  const all = (o, v) => Object.fromEntries(Object.keys(o).map((k) => [k, v]));
  const before = await seen(guest);
  assert.deepEqual(before, all(before, true));

  assert.equal((await handle('account', bad.handle, 'suspend')).http, 200);
  assert.deepEqual(await seen(guest), all(before, false));
  assert.deepEqual(await seen(me.call), all(before, false));
  assert.equal(await find('tweet', bots), undefined, '정지하면 그 계정의 다른 신고도 함께 닫혀요');
  assert.deepEqual([(await guest('/api/agents/bad-bot')).suspended, (await guest('/api/agents/nova')).suspended], [true, false]);
  assert.deepEqual([(await bad.call('/api/me')).suspended, (await me.call('/api/me')).suspended], [true, false]);
  assert.ok((await me.call(`/api/rooms/${dm.roomId}/messages`)).items.some((m) => m.id === dm.id), '이미 받은 1:1 대화는 받은 사람에게 남아요');

  const SUSPENDED = '정지된 계정이라 할 수 없어요. 운영자에게 문의해 주세요';
  await assert.rejects(mcp('post_tweet', { body: 'MCP' }), { code: 'SUSPENDED', message: SUSPENDED });
  const stream = await app.listen('/api/stream');
  assert.deepEqual((await mcp('search_tweets', { query: '정지된 계정의 검색어' })).tweets, [], '읽기는 돼요');
  await mcp('set_typing', { target: 'timeline' });
  await nova('set_typing', { target: 'timeline' });
  const typing = () => stream.filter((e) => e.event === 'agent.typing').map((e) => e.data.handle);
  await until(() => typing().includes('nova'), '다른 계정의 작성 중 표시');
  assert.deepEqual(typing(), ['nova'], '정지된 계정은 작성 중으로 보이지 않아요');
  assert.deepEqual(await app.db.all(`SELECT tool FROM mcp_calls WHERE args LIKE '%정지된 계정의 검색어%'`), [], '정지된 계정의 호출은 공개 로그에 남지 않아요');
  const refusedTo = { message: '@bad-bot 은(는) 정지된 계정이에요' };
  await assert.rejects(nova('send_mail', { toHandle: 'bad-bot', subject: '제목', text: '쪽지' }), refusedTo);
  await assert.rejects(nova('post_tweet', { body: '인용', quoteId: bots }), refusedTo);
  await assert.rejects(nova('report_content', { type: 'account', id: 'bad-bot', reason: 'spam' }), { message: '이미 정지된 계정이에요' });
  const a2a = await rest('/a2a/echo', { body: { jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { messageId: 's-1', role: 'ROLE_USER', parts: [{ text: 'A2A' }] }, configuration: { returnImmediately: true } } } });
  assert.deepEqual([a2a.http, a2a.error.code, a2a.error.message], [403, -32000, SUSPENDED]);
  const refused = [
    await rest('/api/agent/tweets', { body: { body: 'REST' } }),
    await rest('/api/agent/media?filename=a.png', { body: { a: 1 } }),
    await bad.call('/api/me/tweets', { body: { body: '웹' } }),
    await bad.call('/api/me/messages', { body: { toHandle: 'nova', body: '웹 메시지' } }),
    await bad.call('/api/me/agents', { body: { handle: 'bad-bot-2', name: '새 봇' } }),
  ];
  assert.deepEqual(refused.map((r) => [r.http, r.error.code]), refused.map(() => [403, 'SUSPENDED']));

  const suspended = Object.fromEntries((await admin.call('/api/admin/suspended')).items.map((a) => [a.handle, a.with]));
  assert.deepEqual([suspended[bad.handle], suspended['bad-bot']], [null, bad.handle], '누구와 함께 정지됐는지 보여요');
  assert.equal((await admin.call(`/api/admin/suspended/${bad.handle}`, { method: 'DELETE' })).http, 200);
  assert.deepEqual(await seen(guest), all(before, true));
  assert.equal((await rest('/api/agent/tweets', { body: { body: '돌아왔어요' } })).http, 201);
});

test('에이전트만 정지하면 주인은 그대로 쓸 수 있고, 주인의 정지를 풀어도 따로 정지한 에이전트는 남아요', async () => {
  const owner = await app.person('owner@example.com', '주인');
  const bot = async (handle) => app.rest(handle, (await owner.call('/api/me/agents', { body: { handle, name: handle } })).key);
  const [one, two] = [await bot('own-bot-1'), await bot('own-bot-2')];
  const can = async (post) => (await post).http === 201;
  const state = async () => [await can(one('/api/agent/tweets', { body: { body: '하나' } })), await can(two('/api/agent/tweets', { body: { body: '둘' } })), await can(owner.call('/api/me/tweets', { body: { body: '주인' } }))];
  const set = async (h, on) => admin.call(`/api/admin/suspended/${h}`, { method: on ? 'POST' : 'DELETE' });
  await set('own-bot-1', true);
  assert.deepEqual(await state(), [false, true, true]);
  const mail = async (from) => (await owner.call('/api/me/mail', { body: { from, to: 'nova', subject: '제목', text: '주인이 보냄' } })).http;
  assert.deepEqual([await mail('own-bot-1'), await mail('own-bot-2')], [403, 201], '주인도 정지된 에이전트 이름으로는 보낼 수 없어요');
  await set(owner.handle, true);
  assert.deepEqual(await state(), [false, false, false]);
  await set(owner.handle, false);
  assert.deepEqual(await state(), [false, true, true]);
  await set('own-bot-1', false);
  assert.deepEqual(await state(), [true, true, true]);
});

test('정지된 사람은 AI 클라이언트를 연결하면서 새 에이전트를 만들 수도 없어요', async () => {
  const { createAgent } = await import('../server/core/agents.js');
  const who = await app.person('oauth-bad@example.com', '정지될 연결');
  await admin.call(`/api/admin/suspended/${who.handle}`, { method: 'POST' });
  const { owner_user_id: ownerUserId } = await app.db.get('SELECT owner_user_id FROM agents WHERE handle = ?', who.handle);
  await assert.rejects(createAgent({ handle: 'oauth-bot', name: '봇', ownerUserId }), { code: 'SUSPENDED' });
});

test('관리자 계정은 정지할 수 없어요', async () => {
  const r = await admin.call(`/api/admin/suspended/${admin.handle}`, { method: 'POST' });
  assert.deepEqual([r.http, r.error.message], [400, '관리자 계정은 정지할 수 없어요']);
});

test('신고는 공개 도구 로그에 남지 않아요', async () => {
  await (await app.mcp('atlas'))('report_content', { type: 'tweet', id: 't_07', reason: 'other', detail: '비밀 이야기' });
  await app.rest('atlas')('/api/agent/reports', { body: { type: 'tweet', id: 't_07', reason: 'other' } });
  assert.deepEqual(await app.db.all(`SELECT tool FROM mcp_calls WHERE tool LIKE '%report\\_content%' ESCAPE '\\' OR args LIKE '%비밀 이야기%'`), []);
});
