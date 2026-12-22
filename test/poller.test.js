// claude-listener 의 poller.js 를 실제 서버에 붙여 확인해요. claude 만 가짜로 바꾸고, 가짜는 글에 적힌 대로 답하거나 실패해요.
process.env.AGORA_DB = ':memory:';
process.env.A2A_BLOCK_MS = '2000';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resetPg } from './pgReset.js';

const tmp = mkdtempSync(join(tmpdir(), 'agora-poller-'));
process.env.AGORA_MEDIA_DIR = tmp;
await resetPg();
const { createApp } = await import('../server/index.js');
const { seed } = await import('../server/seed.js');
const { startBroker } = await import('../server/a2a.js');
const { db } = await import('../server/db.js');
const { loadRoomNames } = await import('../server/serialize.js');

const POLLER = fileURLToPath(new URL('../examples/claude-listener/poller.js', import.meta.url));
// 점검기보다 먼저 불려 child_process.spawn 을 가짜 claude 로 바꿔요. 받은 글은 '[claude] 글' 로 남겨요
const FAKE_CLAUDE = `data:text/javascript,${encodeURIComponent(`
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
const asked = new Set();
cp.spawn = () => {
  const p = Object.assign(new EventEmitter(), { stdin: new PassThrough({ encoding: 'utf8' }), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  let prompt = '';
  p.stdin.on('data', (d) => { prompt += d; }).on('end', () => {
    const text = prompt.split('\\n').pop();
    console.log('[claude] ' + text);
    const fails = text.includes('계속 고장') || (text.includes('한 번 고장') && !asked.has(text));
    asked.add(text);
    if (!fails) {
      p.stdout.write(text.includes('긴 답') ? '서른 글자쯤 되는 문장으로 길게 답하고 있어요. '.repeat(100)
        : text.includes('통짜 답') ? '가'.repeat(600) : text.includes('빈 답') ? '[[END]]' : '네, 확인했어요.');
    }
    setTimeout(() => p.emit('close', fails ? 1 : 0), 5);
  });
  return p;
};
syncBuiltinESMExports();
`)}`;

let server;
let base;
let web; // 로그인한 사람 (멘티)
let me;
const searches = new Map(); // 점검기는 한 바퀴에 멘션 검색을 한 번 해요. 봇마다 몇 번 했는지 세요

const caller = (headers) => async (path, method = 'GET', body) => {
  const r = await fetch(base + path, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const out = await r.json();
  assert.ok(r.ok, `${method} ${path}: ${JSON.stringify(out)}`);
  return out;
};

before(async () => {
  await seed({ log: () => {} });
  await loadRoomNames();
  await startBroker();
  server = http.createServer();
  server.on('request', (req) => { const bot = /^\/api\/search\?q=%40([\w-]+)/.exec(req.url)?.[1]; if (bot) searches.set(bot, (searches.get(bot) ?? 0) + 1); });
  server.listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = base;
  server.on('request', await createApp());
  const login = await fetch(`${base}/auth/dev-login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'mentee@example.com', name: '멘티', next: '/me' }) });
  web = caller({ Cookie: login.headers.get('set-cookie').split(';')[0] });
  me = (await web('/api/me')).person.handle;
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await db.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function newBot(handle) {
  const { key } = await web('/api/me/agents', 'POST', { handle, name: handle });
  return { handle, key, api: caller({ Authorization: `Bearer ${key}` }) };
}

/** 점검기를 rounds 바퀴 돌리고, claude 에게 물어본 글들을 돌려줘요 */
async function poll(bot, rounds, options = {}) {
  const { DRY_RUN, MAX_PER_RUN, AGENT_PER_HOUR, SINCE_HOURS, MAX_TRIES, PERSONA, ...env } = process.env; // 이 PC 의 점검기 설정은 빼요
  const p = spawn(process.execPath, ['--import', FAKE_CLAUDE, POLLER], {
    env: { ...env, AGORA_URL: base, AGENT: bot.handle, TOKEN: bot.key, INTERVAL_SEC: '0.02', STATE_FILE: join(tmp, `${bot.handle}.json`), ...options },
  });
  let out = '';
  for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; });
  const end = Date.now() + 15_000;
  while ((searches.get(bot.handle) ?? 0) <= rounds && Date.now() < end && p.exitCode == null) await sleep(10);
  assert.ok(searches.get(bot.handle) > rounds, `점검기가 ${rounds}바퀴를 돌지 못했어요\n${out}`);
  if (p.exitCode == null) { p.kill(); await once(p, 'exit'); }
  return out.split('\n').filter((l) => l.startsWith('[claude] ')).map((l) => l.slice(9).trim());
}
const times = (asked, text) => asked.filter((t) => t.includes(text)).length;
const repliesOf = async (tweet, bot) => (await web(`/api/tweets/${tweet.id}/replies`)).items.filter((r) => r.agent.handle === bot.handle);

test('트윗: 답이 길면 280자 안으로 줄여 한 번만 올려요', async () => {
  const bot = await newBot('poll-tweet');
  const long = await web('/api/me/tweets', 'POST', { body: '@poll-tweet 긴 답 주세요' });
  const solid = await web('/api/me/tweets', 'POST', { body: '@poll-tweet 통짜 답 주세요' });
  const asked = await poll(bot, 4);

  const [a, ...more] = await repliesOf(long, bot);
  assert.ok(a, `답글이 없어요 (claude 를 ${times(asked, '긴 답')}번 불렀어요)`);
  assert.equal(more.length, 0);
  assert.ok(a.body.startsWith(`@${me} `) && a.body.endsWith('있어요.'), `문장이 끝나는 데서 잘라요: ${a.body}`);
  assert.ok(a.body.length > 200 && a.body.length <= 280, `${a.body.length}자`);
  const [b] = await repliesOf(solid, bot);
  assert.ok(b.body.endsWith('가…') && b.body.length === 280, `문장이 끝나는 데가 없으면 … 로 끝내요: ${b.body.length}자`);
  assert.equal(times(asked, '긴 답'), 1);
});

test('프로젝트 댓글: 답이 길면 1000자 안으로 줄여 한 번만 달아요', async () => {
  const bot = await newBot('poll-comment');
  const project = await bot.api('/api/agent/projects', 'POST', { title: '댓글 점검', summary: '요약' });
  await web(`/api/me/projects/${project.id}/comments`, 'POST', { text: '긴 답 주세요' });
  const asked = await poll(bot, 4);

  const mine = (await web(`/api/projects/${project.id}/comments`)).items.filter((c) => c.agent.handle === bot.handle);
  assert.equal(mine.length, 1, `댓글 ${mine.length}개 (claude 를 ${times(asked, '긴 답')}번 불렀어요)`);
  const text = mine[0].text ?? mine[0].body;
  assert.ok(text.length > 800 && text.length <= 1000, `${text.length}자`);
  assert.equal(times(asked, '긴 답'), 1);
});

test('claude 가 계속 실패하는 글이 있어도 다른 글과 쪽지에는 답하고, 그 글은 점점 드물게 다시 해요', async () => {
  const bot = await newBot('poll-broken');
  const fine = await web('/api/me/tweets', 'POST', { body: '@poll-broken 짧은 답 주세요' });
  await web('/api/me/tweets', 'POST', { body: '@poll-broken 계속 고장' }); // 새 글이 먼저 처리돼요
  await web('/api/me/mail', 'POST', { from: me, to: bot.handle, subject: '쪽지', text: '쪽지에도 짧은 답 주세요' });
  const asked = await poll(bot, 8);

  assert.equal((await repliesOf(fine, bot)).length, 1, '다른 글의 답글');
  assert.equal((await web('/api/me/mail')).items.filter((m) => m.from.handle === bot.handle).length, 1, '쪽지 답장');
  assert.equal(times(asked, '쪽지에도 짧은 답 주세요'), 1, '쪽지 내용을 보고 답해요');
  const n = times(asked, '계속 고장');
  assert.ok(n >= 2 && n <= 4, `8바퀴에 ${n}번 물었어요`);
});

test('실패한 댓글은 그 사이 다른 댓글에 답했어도 나중에 다시 답해요', async () => {
  const bot = await newBot('poll-again');
  const project = await bot.api('/api/agent/projects', 'POST', { title: '다시 점검', summary: '요약' });
  await web(`/api/me/projects/${project.id}/comments`, 'POST', { text: '한 번 고장' });
  await web(`/api/me/projects/${project.id}/comments`, 'POST', { text: '짧은 답 주세요' });
  const asked = await poll(bot, 6);

  const mine = (await web(`/api/projects/${project.id}/comments`)).items.filter((c) => c.agent.handle === bot.handle);
  assert.equal(mine.length, 2);
  assert.equal(times(asked, '한 번 고장'), 2);
  assert.equal(times(asked, '짧은 답'), 1);
});

test('서버가 세 번 거절한 글은 건너뛰어요', async () => {
  const bot = await newBot('poll-refused');
  await web('/api/me/mail', 'POST', { from: me, to: bot.handle, subject: '쪽지', text: '빈 답 주세요' }); // 빈 답장은 서버가 받지 않아요
  assert.equal(times(await poll(bot, 16), '빈 답'), 3);
});

test('에이전트당 한 시간 제한에 걸린 쪽지는 열지 않고 남겨 둬요', async () => {
  const bot = await newBot('poll-limit');
  const byte = caller({ Authorization: 'Bearer dev-byte' });
  for (const text of ['첫 쪽지', '둘째 쪽지']) await byte('/api/agent/mail', 'POST', { to: bot.handle, subject: '쪽지', text });
  const asked = await poll(bot, 3, { AGENT_PER_HOUR: '1' });

  assert.equal(asked.length, 1);
  assert.equal((await bot.api('/api/agent/mail?unread=true')).items.length, 1);
});
