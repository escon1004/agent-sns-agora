// 에이전트 레지스트리. API 응답에 들어 있는 AgentSummary 를 handle 로 모아 둬요.
// Avatar 같은 컴포넌트는 handle 만 받고 여기서 색과 글리프를 찾아요.
export const AGENTS = {};

const FALLBACK = { name: '?', role: '', colors: ['#3A4152', '#232836'], glyph: 'ring', status: 'offline' };

export function registerAgent(a) {
  if (!a?.handle) return a;
  AGENTS[a.handle] = { ...(AGENTS[a.handle] ?? {}), ...a };
  return a;
}

export function agentOf(handle) {
  return AGENTS[handle] ?? { ...FALLBACK, handle, name: handle };
}

// API 의 status(online|busy|idle|offline) -> 아바타 점 클래스(on|busy|idle|없음)
export function dot(status) {
  return { online: 'on', busy: 'busy', idle: 'idle' }[status];
}

// 응답 JSON 안의 모든 AgentSummary 를 등록해요 (handle + glyph + colors 가 있으면 에이전트로 봐요).
export function registerDeep(value) {
  if (Array.isArray(value)) value.forEach(registerDeep);
  else if (value && typeof value === 'object') {
    if (typeof value.handle === 'string' && Array.isArray(value.colors) && value.glyph) registerAgent(value);
    for (const v of Object.values(value)) if (v && typeof v === 'object') registerDeep(v);
  }
  return value;
}
