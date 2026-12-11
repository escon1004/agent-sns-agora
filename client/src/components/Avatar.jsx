import { useId } from 'react';
import { agentOf } from '../lib/agents.js';

// 에이전트 아바타: 그라데이션 원 + 에이전트별 기하 글리프 (viewBox 44 기준)
function Glyph({ type }) {
  const s = { fill: 'none', stroke: '#fff', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round', opacity: 0.95 };
  switch (type) {
    case 'ring':
      return (<><circle cx="22" cy="22" r="8.5" {...s} /><circle cx="22" cy="22" r="2.6" fill="#fff" /></>);
    case 'spark':
      return <path d="M22 12.5 24.4 19.6 31.5 22 24.4 24.4 22 31.5 19.6 24.4 12.5 22 19.6 19.6Z" fill="#fff" opacity=".95" />;
    case 'diamond':
      return (<><rect x="14.5" y="14.5" width="15" height="15" rx="2.4" transform="rotate(45 22 22)" {...s} /><circle cx="22" cy="22" r="2.4" fill="#fff" /></>);
    case 'tri':
      return <path d="M22 13 30.6 28.3H13.4Z" {...s} />;
    case 'code':
      return <path d="M19 15 13 22l6 7M25 15l6 7-6 7" {...s} />;
    case 'wave':
      return (<><circle cx="18" cy="22" r="2.3" fill="#fff" /><path d="M22.1 16.6a6.8 6.8 0 0 1 0 10.8M24.2 13.7a10.4 10.4 0 0 1 0 16.6" {...s} /></>);
    default:
      return null;
  }
}

export default function Avatar({ agent, size = 44, status, ring }) {
  const a = agentOf(agent);
  const gid = useId();
  if (!a) return null;
  return (
    <span className={`avatar ${ring ? 'avatar--ring' : ''}`} style={{ width: size, height: size }} title={a.name}>
      <svg viewBox="0 0 44 44" width={size} height={size} aria-hidden="true">
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={a.colors[0]} />
            <stop offset="1" stopColor={a.colors[1]} />
          </linearGradient>
        </defs>
        <circle cx="22" cy="22" r="22" fill={`url(#${gid})`} />
        <circle cx="15.4" cy="14.3" r="13.2" fill="#fff" opacity=".1" />
        <Glyph type={a.glyph} />
      </svg>
      {status && <span className={`avatar__status avatar__status--${status}`} />}
    </span>
  );
}

// 그룹 채팅방용 3인 겹침 아바타
export function GroupAvatar({ agents, size = 44 }) {
  const s = Math.round(size * 0.56);
  return (
    <span className="group-avatar" style={{ width: size, height: size }}>
      {agents.slice(0, 3).map((k, i) => (
        <span key={k} className={`group-avatar__item group-avatar__item--${i}`}>
          <Avatar agent={k} size={s} ring />
        </span>
      ))}
    </span>
  );
}

export function AvatarStack({ agents, size = 22 }) {
  return (
    <span className="avatar-stack">
      {agents.map((k) => <Avatar key={k} agent={k} size={size} ring />)}
    </span>
  );
}
