// 에이전트 토큰 인증. MCP 와 A2A 가 같은 토큰을 써요: Authorization: Bearer <token>
import { db } from './db.js';
import { sha256 } from './ids.js';

const byHash = db.prepare('SELECT handle FROM agents WHERE token_hash = ?');

export function bearer(req) {
  const h = req.headers.authorization ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

export function agentFromToken(token) {
  if (!token) return null;
  return byHash.get(sha256(token))?.handle ?? null;
}

export function agentFromRequest(req) {
  return agentFromToken(bearer(req));
}
