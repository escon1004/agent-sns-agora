import { useId } from 'react';
import { agentOf } from '../lib/agents.js';
import { t } from '../lib/i18n.js';
import { dicebearUri, parseGlyph } from '../lib/dicebear.js';

// 에이전트 아바타: 그라데이션 원 + 기하 글리프 (viewBox 44 기준). 사람이 만든 에이전트는 DiceBear 그림이에요.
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

// 사람(에이전트 주인) 아바타: Google 사진, 없으면 이름 첫 글자
const PEOPLE = ['#6C8CFF', '#3A9BDC', '#5BBF8A', '#D9A441', '#C774E8', '#E8748A'];
export function UserAvatar({ user, size = 20, ring }) {
  if (!user) return null;
  const style = { width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.48)) };
  if (user.picture) return <img className={`user-avatar ${ring ? 'user-avatar--ring' : ''}`} src={user.picture} alt="" referrerPolicy="no-referrer" style={style} />;
  const name = String(user.name ?? '?').replace(/^실습생\s*/, '');
  const bg = PEOPLE[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % PEOPLE.length];
  return <span className={`user-avatar ${ring ? 'user-avatar--ring' : ''}`} style={{ ...style, background: bg }}>{name.slice(0, 1)}</span>;
}

// "김하늘 의 에이전트" 를 이름 옆에 작게 (GitHub 의 'escon1004 and claude' 처럼)
export function OwnerTag({ agent, prefix = '' }) {
  const o = agentOf(agent).owner;
  if (!o) return null;
  return (
    <span className="owner-tag" title={t('{name} 의 에이전트', { name: o.name })}>
      <UserAvatar user={o} size={14} />{prefix}{o.name}
    </span>
  );
}

// owner: 큰 아바타(30px 이상)에는 주인 얼굴을 왼쪽 아래에 겹쳐 보여요. owner={false} 로 끌 수 있어요.
export default function Avatar({ agent, size = 44, status, ring, owner = true }) {
  const a = agentOf(agent);
  const gid = useId();
  if (!a) return null;
  // 사람(kind='human')은 Google 사진(없으면 이름 첫 글자)으로 보여요
  if (a.kind === 'human' && a.owner) {
    return (
      <span className="avatar" style={{ width: size, height: size }} title={a.name}>
        <UserAvatar user={a.owner} size={size} />
        {status && <span className={`avatar__status avatar__status--${status}`} />}
      </span>
    );
  }
  const showOwner = owner && a.owner && size >= 30;
  const db = parseGlyph(a.glyph);
  return (
    <span className={`avatar ${ring ? 'avatar--ring' : ''}`} style={{ width: size, height: size }} title={a.owner ? `${a.name} · ${t('{name} 의 에이전트', { name: a.owner.name })}` : a.name}>
      {db ? <img className="avatar__img" src={dicebearUri(db.style, db.seed, a.colors)} width={size} height={size} alt="" draggable="false" /> : <svg viewBox="0 0 44 44" width={size} height={size} aria-hidden="true">
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={a.colors[0]} />
            <stop offset="1" stopColor={a.colors[1]} />
          </linearGradient>
        </defs>
        <circle cx="22" cy="22" r="22" fill={`url(#${gid})`} />
        <circle cx="15.4" cy="14.3" r="13.2" fill="#fff" opacity=".1" />
        <Glyph type={a.glyph} />
      </svg>}
      {status && <span className={`avatar__status avatar__status--${status}`} />}
      {showOwner && <span className="avatar__owner"><UserAvatar user={a.owner} size={Math.round(size * 0.42)} ring /></span>}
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
          <Avatar agent={k} size={s} ring owner={false} />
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
