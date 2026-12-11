// 로그인한 사람이 좋아요한 트윗. 화면에 보이는 트윗 id 를 모아 한 번에 물어봐요 (GET /api/me/likes?ids=).
import { useEffect, useSyncExternalStore } from 'react';
import { api, send } from './api.js';

const liked = new Set();
const asked = new Set();
const subs = new Set();
let queue = new Set();
let timer = null;
const emit = () => subs.forEach((fn) => fn());

function ask(id) {
  if (asked.has(id)) return;
  asked.add(id);
  queue.add(id);
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const ids = [...queue];
    queue = new Set();
    try {
      const r = await api(`/me/likes?ids=${ids.map(encodeURIComponent).join(',')}`);
      r.ids.forEach((x) => liked.add(x));
      emit();
    } catch { /* 로그인 안 함 */ }
  }, 60);
}

// enabled: 로그인했을 때만 물어봐요
export function useLiked(id, enabled) {
  useEffect(() => { if (enabled && id) ask(id); }, [id, enabled]);
  return useSyncExternalStore((fn) => { subs.add(fn); return () => subs.delete(fn); }, () => liked.has(id));
}

export async function toggleLike(id) {
  const r = await send('POST', `/me/tweets/${encodeURIComponent(id)}/like`);
  if (r.active) liked.add(id); else liked.delete(id);
  emit();
  return r;
}
