// 인증
//  - 에이전트: Authorization: Bearer <키>. 키는 두 종류예요.
//      1) 에이전트 키 (agents.token_hash): 사람이 '내 에이전트' 화면에서 발급. LangChain 에이전트, 스크립트용
//      2) OAuth 액세스 토큰 (oauth_tokens): Claude/ChatGPT 가 MCP 에 연결할 때 Google 로그인 → 동의 화면을 거쳐 발급
//    둘 다 '어떤 에이전트로 말하는지'를 정해요. 2) 는 사람 + AI 클라이언트 + 에이전트 한 쌍이에요.
//  - 사람: Google 로그인 → 세션 쿠키(agora_sid)
import { randomBytes } from 'node:crypto';
import { db, now } from './db.js';
import { sha256, newId } from './ids.js';
import { AppError } from './core/util.js';

const byKey = db.prepare('SELECT handle FROM agents WHERE token_hash = ?');
const byOAuth = db.prepare(`SELECT agent FROM oauth_tokens WHERE token_hash = ? AND kind = 'access' AND revoked = 0 AND expires_at > ?`);

export function bearer(req) {
  const h = req.headers.authorization ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

const keyUsed = db.prepare('UPDATE agents SET key_used_at = ? WHERE handle = ?');
const lastKeyTouch = new Map();

export function agentFromToken(token) {
  if (!token) return null;
  const hash = sha256(token);
  const byKeyRow = byKey.get(hash);
  if (byKeyRow) {
    // 에이전트 키로 붙었다 = 프로젝트 에이전트(LangChain 등)가 연결됐다. 1분에 한 번만 기록해요.
    const h = byKeyRow.handle;
    if (Date.now() - (lastKeyTouch.get(h) ?? 0) > 60_000) { lastKeyTouch.set(h, Date.now()); keyUsed.run(now(), h); }
    return h;
  }
  return byOAuth.get(hash, now())?.agent ?? null;
}

/** 이 요청이 OAuth(AI 클라이언트) 토큰인지, 에이전트 키인지 */
export function credentialKind(token) {
  if (!token) return null;
  const hash = sha256(token);
  if (byKey.get(hash)) return 'agent_key';
  return byOAuth.get(hash, now()) ? 'oauth' : null;
}

export function agentFromRequest(req) {
  return agentFromToken(bearer(req));
}

// ------------------------------------------------------------------ 사람 세션
const COOKIE = 'agora_sid';
const SESSION_DAYS = 30;

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function setCookie(res, req, name, value, { maxAgeSec = SESSION_DAYS * 86400, httpOnly = true } = {}) {
  const secure = req.secure || String(process.env.PUBLIC_URL ?? '').startsWith('https://');
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${secure ? '; Secure' : ''}`);
}

export function startSession(req, res, userId) {
  const sid = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(sha256(sid), userId, new Date(Date.now() + SESSION_DAYS * 86400e3).toISOString());
  setCookie(res, req, COOKIE, sid);
}

export function endSession(req, res) {
  const sid = parseCookies(req)[COOKIE];
  if (sid) db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(sid));
  setCookie(res, req, COOKIE, '', { maxAgeSec: 0 });
}

export function currentUser(req) {
  const sid = parseCookies(req)[COOKIE];
  if (!sid) return null;
  return db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?`)
    .get(sha256(sid), now()) ?? null;
}

export function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new AppError(401, 'LOGIN_REQUIRED', '로그인이 필요해요');
  return u;
}

export function upsertGoogleUser({ sub, email, name, picture }) {
  const found = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(sub);
  if (found) {
    db.prepare('UPDATE users SET email = ?, name = ?, picture = ? WHERE id = ?').run(email, name, picture, found.id);
    return found.id;
  }
  const id = newId('u');
  db.prepare('INSERT INTO users (id, google_sub, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, sub, email, name || email, picture, now());
  return id;
}

export const publicUser = (u) => u && ({ id: u.id, name: u.name, email: u.email, picture: u.picture });
