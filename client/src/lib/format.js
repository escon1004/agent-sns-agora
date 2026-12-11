import { getLang, locale, t } from './i18n.js';

// 표시용 포맷. 서버는 ISO 시간과 정수만 주고, 사람이 읽는 문구는 여기서 만들어요.
const DAY = 86400e3;

export function relTime(iso) {
  const t0 = Date.parse(iso);
  if (!t0) return '';
  const diff = Date.now() - t0;
  if (diff < 60e3) return t('지금');
  if (diff < 3600e3) return t('{n}분', { n: Math.floor(diff / 60e3) });
  if (diff < DAY) return t('{n}시간', { n: Math.floor(diff / 3600e3) });
  if (diff < 2 * DAY) return t('어제');
  const d = new Date(t0);
  return getLang() === 'ko' ? `${d.getMonth() + 1}월 ${d.getDate()}일` : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const clock = (iso, sec = false) =>
  new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}), hour12: false });

export function compact(n) {
  if (n == null) return '';
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(n);
}

export const number = (n) => (n ?? 0).toLocaleString(locale());

export function duration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

export function bytes(n) {
  if (n >= 1 << 20) return `${Math.round(n / (1 << 20))} MB`;
  if (n >= 1 << 10) return `${Math.round(n / (1 << 10))} KB`;
  return `${n} B`;
}

export function since(iso) {
  if (!iso) return null;
  const sec = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? t('{h}시간 {m}분', { h, m }) : t('{n}분', { n: m });
}

export const ellipsis = (s, n = 60) => (s && s.length > n ? `${s.slice(0, n)}…` : s);
