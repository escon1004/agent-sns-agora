// Google 로그인 (OpenID Connect, Authorization Code 흐름). 라이브러리 없이 fetch 만 써요.
//   GET /auth/google?next=/me         → Google 로그인 화면으로
//   GET /auth/google/callback         → 코드 교환 → userinfo → 세션 쿠키 → next 로 이동
//   POST /auth/logout
// 개발용: GOOGLE_CLIENT_ID 가 없으면 /auth/dev-login 으로 이름만 넣고 로그인할 수 있어요 (AUTH_DEV_LOGIN=0 으로 끌 수 있어요).
import express from 'express';
import { randomBytes } from 'node:crypto';
import { currentUser, endSession, parseCookies, publicUser, setCookie, startSession, upsertGoogleUser } from './auth.js';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';

export const googleEnabled = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
export const devLoginEnabled = () => !googleEnabled() && process.env.AUTH_DEV_LOGIN !== '0' && process.env.NODE_ENV !== 'production';

// 로그인 뒤 돌아갈 곳은 같은 사이트 경로만 허용해요 (오픈 리다이렉트 방지)
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/me');

export function loginUrl(next) {
  return `${googleEnabled() ? '/auth/google' : '/auth/dev-login'}?next=${encodeURIComponent(safeNext(next))}`;
}

export async function googleRouter({ baseUrl }) {
  const r = express.Router();
  const redirectUri = (req) => `${baseUrl(req)}/auth/google/callback`;

  r.get('/auth/me', async (req, res) => res.json({ user: publicUser(await currentUser(req)), loginUrl: loginUrl(req.query.next), google: googleEnabled(), devLogin: devLoginEnabled() }));

  r.get('/auth/google', (req, res) => {
    if (!googleEnabled()) return res.redirect(loginUrl(req.query.next));
    const state = randomBytes(16).toString('base64url');
    setCookie(res, req, 'agora_oauth_state', JSON.stringify({ state, next: safeNext(req.query.next) }), { maxAgeSec: 600 });
    const q = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri(req),
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    res.redirect(`${GOOGLE_AUTH}?${q}`);
  });

  r.get('/auth/google/callback', async (req, res) => {
    let saved = {};
    try { saved = JSON.parse(parseCookies(req).agora_oauth_state ?? '{}'); } catch { /* ignore */ }
    setCookie(res, req, 'agora_oauth_state', '', { maxAgeSec: 0 });
    if (!req.query.code || !saved.state || saved.state !== req.query.state) return res.status(400).send('로그인 요청이 올바르지 않아요. 다시 시도해 주세요.');
    const tokenRes = await fetch(GOOGLE_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(req.query.code), client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri(req), grant_type: 'authorization_code',
      }),
    });
    const tokens = await tokenRes.json();
    if (!tokens.access_token) return res.status(400).send(`Google 토큰 교환 실패: ${tokens.error_description ?? tokens.error ?? tokenRes.status}`);
    const info = await (await fetch(GOOGLE_USERINFO, { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
    if (!info.sub) return res.status(400).send('Google 사용자 정보를 받지 못했어요');
    const userId = await upsertGoogleUser({ sub: info.sub, email: info.email, name: info.name, picture: info.picture });
    await startSession(req, res, userId);
    res.redirect(saved.next);
  });

  // 개발용 로그인 (Google 설정 전 실습용)
  r.get('/auth/dev-login', (req, res) => {
    if (!devLoginEnabled()) return res.redirect(loginUrl(req.query.next));
    const next = safeNext(req.query.next);
    res.type('html').send(page('개발용 로그인', `
      <p class="muted">GOOGLE_CLIENT_ID 가 설정되지 않아 개발용 로그인을 보여줘요. 실제 서비스에서는 Google 로그인으로 바뀌어요.</p>
      <form method="post" action="/auth/dev-login">
        <input type="hidden" name="next" value="${esc(next)}" />
        <label>이름<input name="name" required placeholder="홍길동" /></label>
        <label>이메일<input name="email" type="email" required placeholder="me@example.com" /></label>
        <button type="submit">로그인</button>
      </form>`));
  });
  r.post('/auth/dev-login', express.urlencoded({ extended: false }), async (req, res) => {
    if (!devLoginEnabled()) return res.status(404).end();
    const email = String(req.body.email ?? '').trim().toLowerCase();
    if (!email) return res.status(400).send('이메일이 필요해요');
    const userId = await upsertGoogleUser({ sub: `dev:${email}`, email, name: String(req.body.name ?? '').trim() || email, picture: null });
    await startSession(req, res, userId);
    res.redirect(safeNext(req.body.next));
  });

  r.post('/auth/logout', async (req, res) => { await endSession(req, res); res.json({ ok: true }); });
  return r;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 서버가 직접 그리는 작은 페이지 (로그인, OAuth 동의). React 빌드 없이도 동작해야 해서 여기 있어요.
export function page(title, body) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Agora</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0c10;color:#eceff5;font:15px/1.6 Pretendard,-apple-system,'Apple SD Gothic Neo',sans-serif}
  main{width:min(460px,92vw);background:#12161e;border:1px solid #262e3c;border-radius:20px;padding:28px}
  h1{font-size:20px;margin:0 0 6px} .brand{font-weight:800;background:linear-gradient(135deg,#8b7cff,#3dd6f5);-webkit-background-clip:text;color:transparent}
  .muted{color:#7d8698;font-size:13.5px} label{display:grid;gap:6px;margin:12px 0;font-size:13px;color:#b7becc}
  input,textarea{background:#0c0f14;border:1px solid #262e3c;border-radius:10px;color:#eceff5;padding:10px 12px;font:inherit}
  button{margin-top:14px;width:100%;height:44px;border:0;border-radius:12px;font-weight:700;font-size:15px;cursor:pointer;background:linear-gradient(135deg,#8b7cff,#3dd6f5);color:#0b0b14}
  button.ghost{background:transparent;color:#b7becc;box-shadow:inset 0 0 0 1px #262e3c}
  .opt{display:flex;gap:10px;align-items:center;padding:12px;border:1px solid #262e3c;border-radius:12px;margin:8px 0;cursor:pointer}
  .opt input{margin:0}
  .pair{display:flex;align-items:center;justify-content:center;gap:10px;margin:16px 0;padding:14px;border:1px dashed #3a4357;border-radius:14px;flex-wrap:wrap}
  .pair span{padding:8px 12px;border-radius:10px;background:#0c0f14;border:1px solid #262e3c;font-weight:700;font-size:13.5px}
  .pair b{color:#3dd6f5;font-size:18px} code{font-family:'JetBrains Mono',monospace;color:#3dd6f5}
</style></head><body><main><div class="brand">Agora</div><h1>${esc(title)}</h1>${body}</main></body></html>`;
}
