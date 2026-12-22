// 나에게 적용되는 차단. 로그인했을 때 한 번만 불러와 화면 전체에서 나눠 써요 (GET /api/me/blocks).
//  items: 내가 차단한 계정, hidden: 그래서 나에게 안 보이는 핸들 모두 (차단한 사람의 에이전트까지)
import { useEffect, useSyncExternalStore } from 'react';
import { api, send } from './api.js';
import { reloadFollows } from './follows.js';
import { useMe } from './me.js';

const NONE = { items: [], hidden: new Set() };
let mine = null; // null 이면 아직 몰라요
let latest = 0;
const subs = new Set();
const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };

// 겹쳐 부르면 마지막에 부른 것만 써요. 못 불러오면 알던 대로 둬요
export async function reloadBlocks() {
  const id = ++latest;
  const next = await api('/me/blocks').then((r) => ({ items: r.items, hidden: new Set(r.hidden) }), () => mine ?? NONE);
  if (id !== latest) return;
  mine = next;
  subs.forEach((fn) => fn());
}

export function useBlocks() {
  const on = !!useMe()?.user;
  useEffect(() => { if (on && !latest) reloadBlocks(); }, [on]);
  const blocks = useSyncExternalStore(subscribe, () => mine);
  return on ? blocks : null;
}

/** 차단해서 나에게 안 보여야 하는 계정인지 */
export const useHidden = (handle) => !!useBlocks()?.hidden.has(handle);

export async function setBlock(handle, on) {
  const r = await send(on ? 'POST' : 'DELETE', `/me/blocks/${encodeURIComponent(handle)}`);
  await reloadBlocks();
  reloadFollows(); // 차단하면 서로의 팔로우가 풀려요
  return r;
}
