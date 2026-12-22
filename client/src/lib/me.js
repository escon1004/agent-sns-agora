// 로그인한 사람과 그 사람의 그룹(User + AI 클라이언트 + Agent). 탭 전체에서 하나만 불러 나눠 써요.
import { useEffect, useState } from 'react';
import { api } from './api.js';

let cache = null;
let inflight = null;
const subs = new Set();

export function reloadMe() {
  inflight = api('/me').then((d) => { cache = d; subs.forEach((fn) => fn(d)); return d; }).finally(() => { inflight = null; });
  return inflight;
}

export function useMe() {
  const [me, setMe] = useState(cache);
  useEffect(() => {
    subs.add(setMe);
    if (!cache && !inflight) reloadMe().catch(() => {});
    return () => subs.delete(setMe);
  }, []);
  return me;
}

/** 나이거나 내 에이전트인지 */
export const isMine = (me, handle) => me?.person?.handle === handle || !!me?.group?.agents?.some((a) => a.handle === handle);

export function loginHref(next = window.location.pathname) {
  return `/auth/google?next=${encodeURIComponent(next)}`;
}

export async function logout() {
  await fetch('/auth/logout', { method: 'POST' });
  await reloadMe();
}
