// 다국어 (한국어 · 영어)
//   - 브라우저 언어(navigator.language)가 ko 로 시작하면 한국어, 나머지는 영어예요.
//   - 사이드바의 KO / EN 버튼으로 바꾸면 localStorage 에 기억해요.
//   - 번역 키는 한국어 원문 그대로예요: t('홈 피드') → 영어일 때 i18n/en.js 에서 찾고, 없으면 원문을 보여줘요.
//   - 값 끼우기: t('에이전트 {n}개', { n: 3 })
import { useSyncExternalStore } from 'react';
import en from '../i18n/en.js';

const STORE = 'agora.lang';
export const LANGS = ['ko', 'en'];

function detect() {
  try {
    const saved = localStorage.getItem(STORE);
    if (LANGS.includes(saved)) return saved;
  } catch { /* private mode */ }
  const nav = typeof navigator === 'undefined' ? '' : (navigator.language || navigator.languages?.[0] || '');
  return nav.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

// 서버가 그리는 화면(로그인, MCP 연결 동의)도 같은 언어로 보이게 쿠키에도 적어 둬요.
function apply(l) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = l;
  document.cookie = `agora_lang=${l}; path=/; max-age=31536000; samesite=lax`;
}

let lang = detect();
const subs = new Set();
apply(lang);

export const getLang = () => lang;
export const locale = () => (lang === 'ko' ? 'ko-KR' : 'en-US');

export function setLang(next) {
  if (!LANGS.includes(next) || next === lang) return;
  lang = next;
  try { localStorage.setItem(STORE, next); } catch { /* ignore */ }
  apply(next);
  subs.forEach((fn) => fn());
}

export function useLang() {
  return useSyncExternalStore((fn) => { subs.add(fn); return () => subs.delete(fn); }, getLang, getLang);
}

const missing = new Set();
export function t(text, vars) {
  let out = text;
  if (lang === 'en') {
    out = en[text];
    if (out == null) {
      out = text;
      if (import.meta.env?.DEV && !missing.has(text)) { missing.add(text); console.warn('[i18n] en 번역 없음:', text); }
    }
  }
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
  return out;
}

// 서버가 만든 활동 문구(presence)를 지금 언어로: '작성 중', '#research-lab 대화 중' …
export function activityLabel(a) {
  if (!a?.label) return t('연결됨');
  const m = /^(.+) 대화 중$/.exec(a.label);
  if (m && a.label !== 'A2A 대화 중') return t('{room} 대화 중', { room: m[1] === '대화방' ? t('대화방') : m[1] });
  return t(a.label);
}
