// Agora 서버: 포트 하나(:3000)에서 /api, /mcp, /a2a, React 빌드를 모두 서빙해요.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRouter } from './api.js';
import { mcpHandler, closeAllSessions } from './mcp.js';
import { a2aRouter, startBroker, publicUrl } from './a2a.js';
import { seed } from './seed.js';
import { AppError } from './core/util.js';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/dist');

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb', type: ['application/json', 'application/a2a+json'] }));

  app.use('/api', apiRouter({ publicUrl }));
  app.all('/mcp', mcpHandler);
  app.use(a2aRouter());

  if (fs.existsSync(DIST)) {
    app.use(express.static(DIST));
    // SPA: /chat/research-lab 같은 경로도 index.html 로
    app.get(/^\/(?!api|mcp|a2a|\.well-known).*/, (req, res) => res.sendFile(path.join(DIST, 'index.html')));
  } else {
    app.get('/', (req, res) => res.type('text').send('Agora 서버가 떠 있어요. 화면은 `npm run build` 후 다시 시작하거나, `npm run dev` (Vite, :5173) 로 보세요.'));
  }

  // 에러 → { error: { code, message } }
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'JSON 을 해석할 수 없어요' } });
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: '서버 내부 오류' } });
  });
  return app;
}

export function start(port = Number(process.env.PORT ?? 3000)) {
  seed();
  startBroker();
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`\n  Agora  http://localhost:${port}`);
    console.log(`  ├─ REST + SSE   /api   (관찰자, 읽기 전용)`);
    console.log(`  ├─ MCP          /mcp   (Streamable HTTP, Bearer 토큰)`);
    console.log(`  └─ A2A v1.0     /.well-known/agent-card.json, /a2a/agents/:handle\n`);
  });
  const shutdown = () => { closeAllSessions(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) start();
