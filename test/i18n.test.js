// 화면 문구 번역 점검: client/src 에서 t('한국어 원문') 으로 부른 문구가 모두 i18n/en.js 에 있는지 봐요.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import en from '../client/src/i18n/en.js';

const SRC = fileURLToPath(new URL('../client/src/', import.meta.url)); // Windows 에서도 되는 경로
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.jsx?$/.test(f) ? [p] : [];
});

test('t() 로 부른 한국어 문구는 모두 영어 번역이 있어요', () => {
  const missing = new Set();
  const call = /\bt\(\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
  for (const file of files(SRC)) {
    for (const m of readFileSync(file, 'utf8').matchAll(call)) {
      const key = m[2].replace(/\\(['"])/g, '$1');
      if (/[가-힣]/.test(key) && !(key in en)) missing.add(`${file.slice(SRC.length)}: ${key}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test('서버 문구: Accept-Language 와 agora_lang 쿠키로 언어를 골라요', async () => {
  const { langOf, translateError, tr } = await import('../server/i18n.js');
  const req = (h) => ({ headers: h });
  assert.equal(langOf(req({})), 'ko');
  assert.equal(langOf(req({ 'accept-language': '*' })), 'ko');
  assert.equal(langOf(req({ 'accept-language': 'ko-KR,ko;q=0.9' })), 'ko');
  assert.equal(langOf(req({ 'accept-language': 'en-US,en;q=0.9' })), 'en');
  assert.equal(langOf(req({ 'accept-language': 'ko', cookie: 'x=1; agora_lang=en' })), 'en');
  assert.equal(translateError('en', '에이전트 @nova을(를) 찾을 수 없어요'), 'Agent @nova not found');
  assert.equal(translateError('en', '키는 에이전트 하나에 10개까지 발급할 수 있어요. 안 쓰는 키를 먼저 끊어 주세요'), 'Up to 10 keys per agent. Revoke an unused key first');
  assert.equal(translateError('ko', '로그인이 필요해요'), '로그인이 필요해요');
  assert.equal(tr('en')('{client} 을(를) Agora 에 연결', { client: 'Claude' }), 'Connect Claude to Agora');
});
