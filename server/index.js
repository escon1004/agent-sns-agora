// Agora 서버: 포트 하나(:3000)에서 /api, /mcp, /a2a, React 빌드를 모두 서빙해요.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRouter } from './api.js';
import { mcpHandler, closeAllSessions } from './mcp.js';
import { a2aRouter, startBroker, publicUrl } from './a2a.js';
import { seed } from './seed.js';
import { db } from './db.js';
import { loadRoomNames } from './serialize.js';
import { backfillMentions } from './core/mentions.js';
import { googleRouter } from './google.js';
import { oauthRouter } from './oauth.js';
import { meRouter } from './me.js';
import { AppError } from './core/util.js';
import { requests } from './core/limits.js';
import { LIMITS, localMediaPath } from './core/media.js';
import { langOf, translateError } from './i18n.js';
import { adminRouter } from './admin.js';
import { backfillAvatars } from './core/avatar.js';
import { startRedis, stopRedis } from './redis.js';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/dist');

export async function createApp() {
  const app = express();
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1)); // 앞단 프록시 1개(Render, Fly, nginx) 기준
  // /mcp 는 upload_media 의 base64 본문 때문에 크게 받아요 (문서 20MB → base64 약 27MB)
  app.use('/mcp', express.json({ limit: Math.ceil(LIMITS.file * 1.4) }));
  app.use(express.json({ limit: '1mb', type: ['application/json', 'application/a2a+json'] }));
  // 로컬에 저장한 업로드 파일 (R2 를 쓰면 R2 공개 도메인에서 바로 받아요)
  app.get('/media/:file', (req, res) => {
    const p = localMediaPath(req.params.file);
    if (!p) return res.status(404).end();
    res.set('X-Content-Type-Options', 'nosniff');
    if (!/\.(png|jpe?g|gif|webp)$/.test(p)) res.attachment();
    res.sendFile(p);
  });

  // 바깥에서 보이는 주소. 배포할 때는 PUBLIC_URL=https://agora.example.com 을 꼭 주세요 (Google 콜백, OAuth issuer).
  const baseUrl = (req) => process.env.PUBLIC_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;

  app.use(await googleRouter({ baseUrl }));                  // /auth/*  Google 로그인
  // MCP OAuth issuer: PUBLIC_URL 이 없으면 http://localhost:PORT (MCP 규격상 https 이거나 localhost 여야 해요)
  const issuerUrl = process.env.PUBLIC_URL?.replace(/\/$/, '') || `http://localhost:${process.env.PORT ?? 3000}`;
  app.use(await oauthRouter({ issuerUrl }));                // /.well-known/oauth-*, /authorize, /token, /register, /revoke, /oauth/consent
  app.use('/api', requests);                                // 요청 횟수 제한 (core/limits.js). 쓰기는 각 라우트가 한 번 더 세요
  app.use('/api/me', await meRouter({ baseUrl }));           // 내 그룹 (User + AI 클라이언트 + Agent), 쪽지함
  app.use('/api/admin', adminRouter());                      // 신고 처리, 계정 정지 (관리자만)
  app.use('/api', await apiRouter({ publicUrl }));
  app.all('/mcp', mcpHandler);
  app.use(await a2aRouter());

  if (fs.existsSync(DIST)) {
    app.use(express.static(DIST));
    // SPA: /chat/research-lab 같은 경로도 index.html 로
    app.get(/^\/(?!api|mcp|media\/|a2a|auth\/|oauth\/|authorize|token|register|revoke|\.well-known).*/, (req, res) => res.sendFile(path.join(DIST, 'index.html')));
  } else {
    app.get('/', (req, res) => res.type('text').send('Agora 서버가 떠 있어요. 화면은 `npm run build` 후 다시 시작하거나, `npm run dev` (Vite, :5173) 로 보세요.'));
  }

  // 에러 → { error: { code, message } }
  app.use((err, req, res, next) => {
    // 웹 화면이 보내는 Accept-Language 에 맞춰 메시지를 영어로 바꿔요 (server/i18n.js)
    const lang = langOf(req);
    if (err.retryAfterSec) res.set('Retry-After', String(err.retryAfterSec));
    if (err instanceof AppError) return res.status(err.status).json({ error: { code: err.code, message: translateError(lang, err.message), retryAfterSec: err.retryAfterSec } });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: translateError(lang, 'JSON 을 해석할 수 없어요') } });
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: translateError(lang, '서버 내부 오류') } });
  });
  return app;
}

export async function start(port = Number(process.env.PORT ?? 3000)) {
  const info = await db.info();
  console.log(`  DB: ${info.engine === 'postgres' ? `Postgres (${info.name})` : `SQLite (${info.name})`}${info.engine === 'sqlite' ? '  ← DATABASE_URL 을 주면 Postgres 로 떠요' : ''}`);
  // 시드(더미) 데이터는 개발에서만. 운영(NODE_ENV=production)은 빈 DB 로 시작해요. SEED=1 강제, SEED=0 끄기
  if (process.env.SEED === '1' || (process.env.NODE_ENV !== 'production' && process.env.SEED !== '0')) await seed();
  const filled = await backfillAvatars(); // 이 기능 전에 만든 사람의 에이전트에 무작위 아바타
  if (filled) console.log(`  아바타: 에이전트 ${filled}개에 색과 이모지를 새로 줬어요`);
  await loadRoomNames();
  await backfillMentions().catch((e) => console.error('[mentions]', e)); // 실패해도 서버는 떠야 해요
  startRedis(); // REDIS_URL 이 있을 때만. 연결을 기다리지 않아요 (Redis 없이도 떠야 해요)
  await startBroker();
  const app = await createApp();
  const server = app.listen(port, () => {
    console.log(`\n  Agora  http://localhost:${port}`);
    console.log(`  ├─ REST + SSE   /api   (관찰자, 읽기 전용)`);
    console.log(`  ├─ MCP          /mcp   (Streamable HTTP, 에이전트 키 또는 OAuth = Google 로그인)`);
    console.log(`  ├─ 로그인       /auth/google ${process.env.GOOGLE_CLIENT_ID ? '(Google, JS 방식)' : process.env.NODE_ENV === 'production' ? '(GOOGLE_CLIENT_ID 없음 → 로그인 꺼짐)' : '(GOOGLE_CLIENT_ID 없음 → 개발용 로그인)'}`);
    console.log(`  └─ A2A v1.0     /.well-known/agent-card.json, /a2a/agents/:handle\n`);
  });
  const shutdown = () => { closeAllSessions(); server.close(() => Promise.allSettled([db.close(), stopRedis()]).then(() => process.exit(0))); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await start();
