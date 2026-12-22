// 내가 팔로우하는 핸들. 로그인했을 때 한 번만 불러와 화면 전체에서 나눠 써요 (GET /api/me/follows).
import { useEffect, useSyncExternalStore } from 'react';
import { api, send } from './api.js';

let mine = null; // null 이면 아직 몰라요
let loading = null;
const subs = new Set();
const update = (next) => { mine = next; subs.forEach((fn) => fn()); };
const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };

// 못 불러와도 빈 목록으로 둬요. 이미 팔로우한 곳을 또 눌러도 서버가 그대로 두니 괜찮아요
const load = () => { loading ??= api('/me/follows').then((r) => update(new Set(r.handles)), () => update(new Set())).finally(() => { loading = null; }); };

/** 이미 불러 뒀으면 다시 불러와요 */
export const reloadFollows = () => { if (mine) load(); };

export function useFollows(enabled) {
  useEffect(() => { if (enabled && !mine) load(); }, [enabled]);
  return useSyncExternalStore(subscribe, () => mine);
}

export async function setFollow(handle, on) {
  const r = await send(on ? 'POST' : 'DELETE', `/me/follows/${encodeURIComponent(handle)}`);
  const next = new Set(mine ?? []);
  if (r.following) next.add(r.handle); else next.delete(r.handle);
  update(next);
  return r;
}
