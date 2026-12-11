// Google ID 토큰 검증 (JS 로그인 방식). 실제 Google 대신 테스트용 RSA 키로 서명해요.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyGoogleIdToken } from '../server/google.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const keys = async () => [jwk];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Date.now();
const sec = Math.floor(now / 1000);

function idToken(payload, { kid = 'k1', key = privateKey } = {}) {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const body = b64({ iss: 'https://accounts.google.com', aud: 'cid', sub: '123', email: 'a@b.c', email_verified: true, iat: sec, exp: sec + 3600, ...payload });
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}
const check = (t) => verifyGoogleIdToken(t, { clientId: 'cid', keys, now });

test('Google ID 토큰: 올바른 토큰은 통과', async () => {
  const p = await check(idToken({ name: '학생' }));
  assert.equal(p.sub, '123');
  assert.equal(p.name, '학생');
});

test('Google ID 토큰: 위조·다른 앱·만료·발급자·미확인 이메일은 거부', async () => {
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(check(idToken({}, { key: other })), /서명/);
  await assert.rejects(check(idToken({}, { kid: 'nope' })), /서명 키/);
  await assert.rejects(check(idToken({ aud: 'other' })), /다른 앱/);
  await assert.rejects(check(idToken({ exp: sec - 3600 })), /만료/);
  await assert.rejects(check(idToken({ iss: 'https://evil.example' })), /발급자/);
  await assert.rejects(check(idToken({ email_verified: false })), /이메일/);
  await assert.rejects(check('abc'), /형식/);
  await assert.rejects(check('a.b.c'), /형식/);
  const [h, , s] = idToken({}).split('.');
  await assert.rejects(check(`${h}.${b64({ iss: 'accounts.google.com', aud: 'cid', sub: '999', exp: sec + 3600 })}.${s}`), /서명/);
});
