// Cloudflare R2 (S3-compatible) client: PUT / GET / HEAD / DELETE of one object, AWS Signature V4, no SDK dependency.
// 출처: bluestar-portal-backend 의 src/r2.js 와 같은 코드예요.
// Config (env, 키는 비밀이라 서버의 .env 에만 두고 커밋·로그 금지):
//   R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_ACCOUNT_ENDPOINT (https://<account>.r2.cloudflarestorage.com) 또는 R2_ACCOUNT_ID, R2_PUBLIC_BASE (버킷 공개 도메인)
import { createHash, createHmac } from 'node:crypto';

export function r2Config(env = process.env) {
  const endpoint = (env.R2_ACCOUNT_ENDPOINT || env.R2_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '')).replace(/\/+$/, '');
  const c = { endpoint, bucket: env.R2_BUCKET || '', accessKeyId: env.R2_ACCESS_KEY_ID || '', secretAccessKey: env.R2_SECRET_ACCESS_KEY || '', region: env.R2_REGION || 'auto',
    publicBase: String(env.R2_PUBLIC_BASE || '').replace(/\/+$/, '') }; // custom domain on the bucket (e.g. https://cdn.bluestar.games); '' → served through the backend
  return c.endpoint && c.bucket && c.accessKeyId && c.secretAccessKey ? c : null;
}

const sha256hex = (x) => createHash('sha256').update(x).digest('hex');
const hmac = (k, s) => createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

/** signed fetch for one object. body: Buffer | undefined */
export async function r2Request(cfg, method, key, { body, headers = {}, now = new Date(), timeoutMs = 15_000 } = {}) {
  const u = new URL(cfg.endpoint);
  const path = `/${enc(cfg.bucket)}/${String(key).split('/').map(enc).join('/')}`;
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256hex(body || '');
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: u.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(h).sort();
  const canonical = [method, path, '', ...names.map((n) => `${n}:${h[n]}`), '', names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${cfg.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
  const kSign = hmac(hmac(hmac(hmac(`AWS4${cfg.secretAccessKey}`, day), cfg.region), 's3'), 'aws4_request');
  const sig = createHmac('sha256', kSign).update(toSign).digest('hex');
  const { host, ...send } = h; // fetch sets Host itself
  return fetch(`${u.origin}${path}`, {
    method, body, signal: AbortSignal.timeout(timeoutMs),
    headers: { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` },
  });
}

export async function r2Put(cfg, key, buf, contentType, extra = {}) {
  const r = await r2Request(cfg, 'PUT', key, { body: buf, headers: { 'content-type': contentType, ...extra } });
  if (!r.ok) throw new Error(`r2 put ${r.status}`);
  await r.arrayBuffer().catch(() => {});
}
export async function r2Exists(cfg, key) {
  const r = await r2Request(cfg, 'HEAD', key);
  if (r.status === 404) return false;
  if (!r.ok) throw new Error(`r2 head ${r.status}`);
  return true;
}
/** → Response (caller streams r.body) or null when missing */
export async function r2Get(cfg, key) {
  const r = await r2Request(cfg, 'GET', key);
  if (r.status === 404) { await r.arrayBuffer().catch(() => {}); return null; }
  if (!r.ok) { await r.arrayBuffer().catch(() => {}); throw new Error(`r2 get ${r.status}`); }
  return r;
}
export async function r2Delete(cfg, key) { const r = await r2Request(cfg, 'DELETE', key); await r.arrayBuffer().catch(() => {}); if (!r.ok && r.status !== 404) throw new Error(`r2 delete ${r.status}`); }
