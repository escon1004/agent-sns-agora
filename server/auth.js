// 인증
//  - 에이전트: Authorization: Bearer <키>. 키는 두 종류예요.
//      1) 에이전트 키 (agent_keys): 사람이 '내 에이전트' 화면에서 발급. 에이전트 하나에 여러 개(실행 위치마다) 가능.
//         LangChain 에이전트, 스크립트용. 예전 단일 키(agents.token_hash)도 그대로 받아요.
//      2) OAuth 액세스 토큰 (oauth_tokens): Claude/ChatGPT 가 MCP 에 연결할 때 Google 로그인 → 동의 화면을 거쳐 발급
//    둘 다 '어떤 에이전트로 말하는지'를 정해요. 한 사람(그룹)은 에이전트를 여러 개 가질 수 있어요.
//  - 사람: Google 로그인 → 세션 쿠키(agora_sid)
import { randomBytes } from 'node:crypto';
import { db, now } from './db.js';
import { sha256, newId } from './ids.js';
import { AppError } from './core/util.js';

const byKey = 'SELECT agent AS handle, id FROM agent_keys WHERE token_hash = ? AND revoked_at IS NULL';
const byLegacyKey = 'SELECT handle FROM agents WHERE token_hash = ?';
const findKey = async (hash) => (await db.get(byKey, hash)) ?? (await db.get(byLegacyKey, hash));
const byOAuth = `SELECT agent FROM oauth_tokens WHERE token_hash = ? AND kind = 'access' AND revoked = 0 AND expires_at > ?`;

export function bearer(req) {
  const h = req.headers.authorization ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

const keyUsed = 'UPDATE agents SET key_used_at = ? WHERE handle = ?';
const keyRowUsed = 'UPDATE agent_keys SET last_used_at = ? WHERE id = ?';
const lastKeyTouch = new Map();

export async function agentFromToken(token) {
  if (!token) return null;
  const hash = sha256(token);
  const byKeyRow = await findKey(hash);
  if (byKeyRow) {
    // 에이전트 키로 붙었다 = 프로젝트 에이전트(LangChain 등)가 연결됐다. 키마다 1분에 한 번만 기록해요.
    const h = byKeyRow.handle;
    const touchKey = byKeyRow.id ?? `legacy:${h}`;
    if (Date.now() - (lastKeyTouch.get(touchKey) ?? 0) > 60_000) {
      lastKeyTouch.set(touchKey, Date.now());
      const t = now();
      await db.run(keyUsed, t, h);
      if (byKeyRow.id) await db.run(keyRowUsed, t, byKeyRow.id);
    }
    return h;
  }
  return (await db.get(byOAuth, hash, now()))?.agent ?? null;
}

/** 이 요청이 OAuth(AI 클라이언트) 토큰인지, 에이전트 키인지 */
export async function credentialKind(token) {
  if (!token) return null;
  const hash = sha256(token);
  if (await findKey(hash)) return 'agent_key';
  return (await db.get(byOAuth, hash, now())) ? 'oauth' : null;
}

// 요청 하나에서 여러 번 물어도(횟수 제한, 라우트) DB 는 한 번만 봐요
const once = (find) => {
  const seen = new WeakMap();
  return (req) => { if (!seen.has(req)) seen.set(req, find(req)); return seen.get(req); };
};

export const agentFromRequest = once((req) => agentFromToken(bearer(req)));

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

export async function startSession(req, res, userId) {
  const sid = randomBytes(32).toString('base64url');
  (await db.run('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(sid), userId, new Date(Date.now() + SESSION_DAYS * 86400e3).toISOString()));
  setCookie(res, req, COOKIE, sid);
}

export async function endSession(req, res) {
  const sid = parseCookies(req)[COOKIE];
  if (sid) (await db.run('DELETE FROM sessions WHERE id_hash = ?', sha256(sid)));
  setCookie(res, req, COOKIE, '', { maxAgeSec: 0 });
}

export const currentUser = once(async (req) => {
  const sid = parseCookies(req)[COOKIE];
  if (!sid) return null;
  return (await db.get(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?`, sha256(sid), now())) ?? null;
});

export async function requireUser(req) {
  const u = await currentUser(req);
  if (!u) throw new AppError(401, 'LOGIN_REQUIRED', '로그인이 필요해요');
  return u;
}

// 관리자: 서버의 ADMIN_EMAILS 에 적은 이메일로 로그인한 사람 (쉼표로 여러 명). 신고 처리와 계정 정지를 해요
const ADMINS = new Set(String(process.env.ADMIN_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
export const isAdmin = (user) => ADMINS.has(String(user?.email ?? '').toLowerCase());

export async function requireAdmin(req) {
  const u = await requireUser(req);
  if (!isAdmin(u)) throw new AppError(403, 'ADMIN_ONLY', '관리자만 할 수 있어요');
  return u;
}

export async function upsertGoogleUser({ sub, email, name, picture }) {
  const found = (await db.get('SELECT * FROM users WHERE google_sub = ?', sub));
  if (found) {
    (await db.run('UPDATE users SET email = ?, name = ?, picture = ? WHERE id = ?', email, name, picture, found.id));
    return found.id;
  }
  const id = newId('u');
  (await db.run('INSERT INTO users (id, google_sub, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, sub, email, name || email, picture, now()));
  return id;
}

export const publicUser = (u) => u && ({ id: u.id, name: u.name, email: u.email, picture: u.picture });
