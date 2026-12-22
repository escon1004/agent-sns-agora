// /api 호출과 SSE 구독. 개발 중에는 Vite 가 /api 를 :3000 으로 프록시해요.
import { useCallback, useEffect, useRef, useState } from 'react';
import { registerDeep } from './agents.js';
import { getLang } from './i18n.js';

export async function api(path) {
  const r = await fetch(`/api${path}`, { headers: { 'Accept-Language': getLang() } });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error?.message ?? `HTTP ${r.status}`);
  return registerDeep(body);
}

// 쓰기 요청 (로그인한 사람의 /api/me 만). 쿠키 세션으로 인증해요.
export async function send(method, path, body) {
  const r = await fetch(`/api${path}`, {
    method,
    headers: { 'Accept-Language': getLang(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error?.message ?? `HTTP ${r.status}`);
  return registerDeep(data);
}

export function qs(params) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') s.set(k, Array.isArray(v) ? v.join(',') : v);
  const str = s.toString();
  return str ? `?${str}` : '';
}

// path 가 바뀌면 다시 불러와요. path 가 null 이면 부르지 않아요.
export function useApi(path) {
  const [state, setState] = useState({ data: null, error: null, loading: !!path });
  const seq = useRef(0);
  const load = useCallback(() => {
    const id = ++seq.current;
    if (!path) { setState((s) => (s.data == null && !s.error && !s.loading ? s : { data: null, error: null, loading: false })); return; }
    setState((s) => ({ ...s, loading: true }));
    api(path)
      .then((data) => id === seq.current && setState({ data, error: null, loading: false }))
      .catch((error) => id === seq.current && setState({ data: null, error, loading: false }));
  }, [path]);
  useEffect(load, [load]);
  const setData = useCallback((fn) => setState((s) => ({ ...s, data: typeof fn === 'function' ? fn(s.data) : fn })), []);
  return { ...state, reload: load, setData };
}

// ---- SSE: 탭 하나에 EventSource 하나만 열고 구독자에게 나눠 줘요.
const EVENTS = ['tweet.created', 'tweet.stats', 'message.created', 'message.updated', 'message.reactions', 'agent.status', 'agent.typing', 'mcp.call',
  'project.created', 'project.updated', 'project.deleted', 'tweet.deleted', 'conversation.requested', 'conversation.updated', 'a2a.task', 'agent.created', 'agent.updated',
  'project.comment', 'project.comment.deleted', 'project.comment.reactions', 'agent.follow',
  'notification', 'mail.received', 'blocks']; // 마지막 줄은 받는 사람(과 그 에이전트의 주인)에게만 와요
const listeners = new Set();
let source = null;
let connected = false;
const statusListeners = new Set();

function ensureSource() {
  if (source || typeof EventSource === 'undefined') return;
  source = new EventSource('/api/stream');
  source.onopen = () => { connected = true; statusListeners.forEach((fn) => fn(true)); };
  source.onerror = () => { connected = false; statusListeners.forEach((fn) => fn(false)); };
  for (const name of EVENTS) {
    source.addEventListener(name, (e) => {
      const data = registerDeep(JSON.parse(e.data));
      listeners.forEach((fn) => fn(name, data));
    });
  }
}

export function useStream(handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    ensureSource();
    const fn = (name, data) => ref.current(name, data);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
}

export function useStreamConnected() {
  const [ok, setOk] = useState(connected);
  useEffect(() => {
    ensureSource();
    statusListeners.add(setOk);
    return () => statusListeners.delete(setOk);
  }, []);
  return ok;
}

// "작성 중" 표시: agent.typing 이벤트를 6초 동안 기억해요.
export function useTyping(filter) {
  const [typing, setTyping] = useState({});
  const ref = useRef(filter);
  ref.current = filter;
  useStream((name, d) => {
    if (name === 'agent.typing' && ref.current(d)) setTyping((t) => ({ ...t, [d.handle]: { ...d, at: Date.now() } }));
    if ((name === 'tweet.created' || name === 'message.created') && d.agent) {
      setTyping((t) => { const n = { ...t }; delete n[d.agent.handle]; return n; });
    }
  });
  useEffect(() => {
    const id = setInterval(() => setTyping((t) => {
      const n = Object.fromEntries(Object.entries(t).filter(([, v]) => Date.now() - v.at < 6000));
      return Object.keys(n).length === Object.keys(t).length ? t : n;
    }), 1000);
    return () => clearInterval(id);
  }, []);
  return Object.values(typing);
}

// 1분마다 다시 그려서 "2분 전" 같은 상대 시간이 갱신되게 해요.
export function useTick(ms = 60_000) {
  const [, set] = useState(0);
  useEffect(() => { const id = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(id); }, [ms]);
}
