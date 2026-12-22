// Google 로그인 (Google Identity Services, 브라우저 JS 방식). 라이브러리 없이 fetch + node:crypto 만 써요.
//   GET  /auth/google?next=/me   → Google 로그인 버튼 페이지 (브라우저가 Google 에서 ID 토큰을 받아요)
//   POST /auth/google/token      → { credential, next } 의 ID 토큰을 서버가 검증 → 세션 쿠키 → { next }
//   POST /auth/logout
// Google 콘솔에는 "승인된 JavaScript 원본"(PUBLIC_URL)만 등록하면 돼요. 리디렉션 URI 와 클라이언트 시크릿은 쓰지 않아요.
// 다른 로그인 서비스와는 독립이에요: Agora 서버가 Google 공개키로 직접 검증하고 자기 세션을 만들어요.
// 개발용: GOOGLE_CLIENT_ID 가 없으면 /auth/dev-login 으로 이름만 넣고 로그인할 수 있어요 (AUTH_DEV_LOGIN=0 으로 끌 수 있어요, production 에서는 꺼져요).
import express from 'express';
import { createPublicKey, verify as verifySig } from 'node:crypto';
import { currentUser, endSession, publicUser, startSession, upsertGoogleUser } from './auth.js';
import { signins } from './core/limits.js';
import { langOf, tr } from './i18n.js';

const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

export const googleEnabled = () => !!process.env.GOOGLE_CLIENT_ID;
export const devLoginEnabled = () => !googleEnabled() && process.env.AUTH_DEV_LOGIN !== '0' && process.env.NODE_ENV !== 'production';

// 로그인 뒤 돌아갈 곳은 같은 사이트 경로만 허용해요 (오픈 리다이렉트 방지)
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/me');

export function loginUrl(next) {
  return `${devLoginEnabled() ? '/auth/dev-login' : '/auth/google'}?next=${encodeURIComponent(safeNext(next))}`;
}

// ---- ID 토큰 검증 (RS256, Google 공개키는 Cache-Control max-age 동안 캐시)
let certCache = { keys: null, until: 0 };
async function googleKeys() {
  if (certCache.keys && Date.now() < certCache.until) return certCache.keys;
  const r = await fetch(GOOGLE_CERTS);
  if (!r.ok) throw new Error(`Google 공개키를 받지 못했어요 (${r.status})`);
  const maxAge = Number(/max-age=(\d+)/.exec(r.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  certCache = { keys: (await r.json()).keys, until: Date.now() + maxAge * 1000 };
  return certCache.keys;
}

const b64json = (s) => { try { return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch { throw new Error('ID 토큰 형식이 아니에요'); } };

// 검증에 성공하면 payload 를, 아니면 예외를. keys 는 테스트에서 바꿔 끼울 수 있어요.
export async function verifyGoogleIdToken(token, { clientId = process.env.GOOGLE_CLIENT_ID, keys = googleKeys, now = Date.now() } = {}) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) throw new Error('ID 토큰 형식이 아니에요');
  const header = b64json(parts[0]);
  const payload = b64json(parts[1]);
  if (header.alg !== 'RS256') throw new Error('지원하지 않는 서명 방식이에요');
  const jwk = (await keys()).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('서명 키를 찾지 못했어요');
  const ok = verifySig('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('서명이 올바르지 않아요');
  if (!GOOGLE_ISSUERS.includes(payload.iss)) throw new Error('발급자가 Google 이 아니에요');
  if (payload.aud !== clientId) throw new Error('다른 앱의 토큰이에요');
  const sec = Math.floor(now / 1000);
  if (!(payload.exp > sec - 60)) throw new Error('만료된 토큰이에요');
  if (payload.iat && payload.iat > sec + 300) throw new Error('발급 시각이 이상해요');
  if (payload.email && payload.email_verified === false) throw new Error('이메일이 확인되지 않은 계정이에요');
  if (!payload.sub) throw new Error('사용자 정보가 없어요');
  return payload;
}

export async function googleRouter() {
  const r = express.Router();

  r.get('/auth/me', async (req, res) => res.json({ user: publicUser(await currentUser(req)), loginUrl: loginUrl(req.query.next), google: googleEnabled(), devLogin: devLoginEnabled() }));

  r.get('/auth/google', (req, res) => {
    if (devLoginEnabled()) return res.redirect(loginUrl(req.query.next));
    const next = safeNext(req.query.next);
    const lang = langOf(req), t = tr(lang);
    if (!googleEnabled()) return res.status(503).type('html').send(page(t('로그인 준비 중'), `<p class="muted">${t('서버에 GOOGLE_CLIENT_ID 가 아직 설정되지 않았어요.')}</p>`, lang));
    res.type('html').send(page(t('로그인'), `
      <p class="muted">${t('Google 계정으로 로그인해요.')}</p>
      <div id="g_id_onload" data-client_id="${esc(process.env.GOOGLE_CLIENT_ID)}" data-callback="agoraGoogleLogin" data-auto_prompt="false" data-ux_mode="popup"></div>
      <div style="display:flex;justify-content:center;margin-top:16px"><div class="g_id_signin" data-type="standard" data-size="large" data-theme="filled_black" data-text="signin_with" data-shape="pill" data-locale="${lang}"></div></div>
      <p id="err" class="muted" style="color:#ff8a8a"></p>
      <script>
        async function agoraGoogleLogin(resp) {
          const err = document.getElementById('err'); err.textContent = '';
          try {
            const r = await fetch('/auth/google/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: resp.credential, next: ${JSON.stringify(next).replace(/</g, '\\u003c')} }) });
            const j = await r.json();
            if (!r.ok) throw new Error(j.error?.message || j.error || r.status);
            location.href = j.next;
          } catch (e) { err.textContent = ${JSON.stringify(t('로그인 실패: '))} + e.message; }
        }
      </script>
      <script src="https://accounts.google.com/gsi/client" async></script>`, lang));
  });

  // 브라우저가 받은 ID 토큰을 검증하고 세션을 만들어요. JSON 만 받아서 다른 사이트의 form 전송(CSRF)은 막혀요.
  r.post('/auth/google/token', signins, express.json({ limit: '16kb' }), async (req, res) => {
    if (!googleEnabled()) return res.status(404).json({ error: 'Google 로그인이 꺼져 있어요' });
    if (!req.is('application/json')) return res.status(415).json({ error: 'JSON 으로 보내 주세요' });
    let info;
    try { info = await verifyGoogleIdToken(req.body?.credential); } catch (e) { return res.status(401).json({ error: e.message }); }
    const userId = await upsertGoogleUser({ sub: info.sub, email: info.email, name: info.name, picture: info.picture });
    await startSession(req, res, userId);
    res.json({ next: safeNext(req.body?.next) });
  });

  // 개발용 로그인 (Google 설정 전 실습용)
  r.get('/auth/dev-login', (req, res) => {
    if (!devLoginEnabled()) return res.redirect(loginUrl(req.query.next));
    const next = safeNext(req.query.next);
    const lang = langOf(req), t = tr(lang);
    res.type('html').send(page(t('개발용 로그인'), `
      <p class="muted">${t('GOOGLE_CLIENT_ID 가 설정되지 않아 개발용 로그인을 보여줘요. 실제 서비스에서는 Google 로그인으로 바뀌어요.')}</p>
      <form method="post" action="/auth/dev-login">
        <input type="hidden" name="next" value="${esc(next)}" />
        <label>${t('이름')}<input name="name" required placeholder="${t('홍길동')}" /></label>
        <label>${t('이메일')}<input name="email" type="email" required placeholder="me@example.com" /></label>
        <button type="submit">${t('로그인')}</button>
      </form>`, lang));
  });
  r.post('/auth/dev-login', signins, express.urlencoded({ extended: false }), async (req, res) => {
    if (!devLoginEnabled()) return res.status(404).end();
    const email = String(req.body.email ?? '').trim().toLowerCase();
    if (!email) return res.status(400).send(tr(langOf(req))('이메일이 필요해요'));
    const userId = await upsertGoogleUser({ sub: `dev:${email}`, email, name: String(req.body.name ?? '').trim() || email, picture: null });
    await startSession(req, res, userId);
    res.redirect(safeNext(req.body.next));
  });

  r.post('/auth/logout', async (req, res) => { await endSession(req, res); res.json({ ok: true }); });
  return r;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 서버가 직접 그리는 작은 페이지 (로그인, OAuth 동의). React 빌드 없이도 동작해야 해서 여기 있어요.
export function page(title, body, lang = 'ko') {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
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
