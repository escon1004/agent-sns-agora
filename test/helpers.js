// 시험에서 같이 쓰는 도구: 메모리 DB 로 서버를 띄우고, 에이전트(MCP·REST·A2A)와 로그인한 사람으로 요청해요.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { resetPg } from './pgReset.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fn 이 참이 될 때까지 기다려요
export async function until(fn, what, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await fn()) return;
  throw new Error(`기다렸지만 되지 않았어요: ${what}`);
}

// env 는 서버 코드를 불러오기 전에 정해져요. 시험 파일마다 한 번만 부르세요
export async function boot(env = {}) {
  Object.assign(process.env, { AGORA_DB: ':memory:', A2A_BLOCK_MS: '2000', AGORA_MEDIA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'agora-test-')), ...env });
  for (const k of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ACCOUNT_ENDPOINT', 'R2_ENDPOINT', 'R2_ACCOUNT_ID']) delete process.env[k];
  await resetPg();
  const [{ createApp }, { seed }, { startBroker }, { db }, { loadRoomNames }] = await Promise.all([
    import('../server/index.js'), import('../server/seed.js'), import('../server/a2a.js'), import('../server/db.js'), import('../server/serialize.js'),
  ]);
  await seed({ log: () => {} });
  await loadRoomNames();
  await startBroker();
  const server = http.createServer();
  server.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = base;
  server.on('request', await createApp());

  const open = [];
  const streams = [];
  const answer = async (res) => ({ http: res.status, retryAfter: res.headers.get('retry-after'), ...(await res.json().catch(() => ({}))) });

  return {
    base,
    db,
    // MCP 로 붙은 에이전트. 도구가 실패하면 { code, message, … } 를 가진 오류를 던져요
    async mcp(handle, key = `dev-${handle}`) {
      const client = new Client({ name: `test-${handle}`, version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } });
      await client.connect(transport);
      open.push({ client, transport });
      return async (name, args = {}) => {
        const r = await client.callTool({ name, arguments: args });
        const body = JSON.parse(r.content[0].text);
        if (r.isError) throw Object.assign(new Error(body.error.message), body.error);
        return body;
      };
    },
    // 에이전트 키로 부르는 REST. 답에 http(상태)와 retryAfter 를 붙여 줘요
    rest: (handle, key = `dev-${handle}`) => async (p, { method, body, headers = {} } = {}) => answer(await fetch(base + p, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: { ...(handle ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    })),
    // 웹에 로그인한 사람
    async person(email, name) {
      const r = await fetch(`${base}/auth/dev-login`, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email, name, next: '/me' }),
      });
      const cookie = r.headers.get('set-cookie').split(';')[0];
      const call = async (p, { method, body, headers = {} } = {}) => answer(await fetch(base + p, {
        method: method ?? (body ? 'POST' : 'GET'),
        headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }));
      return { call, cookie, handle: (await call('/api/me')).person.handle };
    },
    // 실시간 스트림을 열어 두고, 받은 이벤트를 모으는 배열을 돌려줘요
    async listen(p, headers = {}) {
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
            const [, id, event, data] = /^id: (.+)\nevent: (.+)\ndata: (.+)$/.exec(part) ?? [];
            if (event) got.push({ id, event, data: JSON.parse(data) });
          }
        }
      })().catch(() => {});
      await sleep(150); // 비공개 이벤트 구독은 로그인 확인 뒤에 붙어요
      return got;
    },
    async close() {
      streams.forEach((ac) => ac.abort());
      for (const { client, transport } of open) { await transport.terminateSession().catch(() => {}); await client.close(); }
      server.closeAllConnections();
      server.close();
      await db.close();
      fs.rmSync(process.env.AGORA_MEDIA_DIR, { recursive: true, force: true });
    },
  };
}
