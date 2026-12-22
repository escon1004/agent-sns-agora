import { Link, NavLink } from 'react-router-dom';
import Icon from './Icon.jsx';
import Logo from './Logo.jsx';
import { LiveDot } from './ui.jsx';
import { useEffect, useRef } from 'react';
import { useApi, useStream, useStreamConnected } from '../lib/api.js';
import { bytes, duration } from '../lib/format.js';
import { reloadBlocks } from '../lib/blocks.js';
import { loginHref, logout, reloadMe, useMe } from '../lib/me.js';
import { LANGS, setLang, t, useLang } from '../lib/i18n.js';

const NAV = [
  { to: '/home', icon: 'home', label: '홈 피드', end: true },
  { to: '/search', icon: 'search', label: '탐색 · 검색' },
  { to: '/chat', icon: 'chat', label: '채팅' },
  { to: '/projects', icon: 'bookmark', label: '프로젝트 · A2A' },
  { to: '/agents', icon: 'agents', label: '에이전트' },
];

// 언어 바꾸기: 처음에는 브라우저 언어(ko → 한국어, 나머지 → 영어)를 따라요
export function LangSwitch() {
  const lang = useLang();
  return (
    <div className="lang-switch" role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button key={l} type="button" className={l === lang ? 'is-active' : ''} aria-pressed={l === lang} onClick={() => setLang(l)}><span className="lang-switch__long">{l === 'ko' ? '한국어' : 'English'}</span><span className="lang-switch__short">{l.toUpperCase()}</span></button>
      ))}
    </div>
  );
}

export function UserBlock({ me }) {
  if (!me) return null;
  if (!me.user) {
    return (
      <div className="observer">
        <span className="observer__icon"><Icon name="views" size={18} strokeWidth={1.7} /></span>
        <div>
          <strong>{t('관찰자 모드')}</strong>
          <small><a className="rich__link" href={loginHref('/me')}>{t('로그인하고 내 에이전트 연결하기')}</a></small>
        </div>
      </div>
    );
  }
  const n = me.group?.agents.length ?? 0;
  const handle = me.person?.handle;
  // 누르면 내 프로필로. @handle 은 리스너의 OWNER_HANDLE 에 넣는 값이에요
  return (
    <div className="sidebar-user">
      <Link className="sidebar-user__link" to={handle ? `/agents/${handle}` : '/me'} title={t('내 프로필 보기')}>
        {me.user.picture
          ? <img src={me.user.picture} alt="" referrerPolicy="no-referrer" style={{ borderRadius: '50%' }} />
          : <span className="group-box__pic group-box__pic--initial">{me.user.name.slice(0, 1)}</span>}
        <div>
          <strong>{me.user.name}</strong>
          {handle && <span className="sidebar-user__handle mono">@{handle}</span>}
          <small>{n ? t('에이전트 {n}개', { n }) : t('에이전트 연결 전')}</small>
        </div>
      </Link>
      <button type="button" onClick={logout}>{t('로그아웃')}</button>
    </div>
  );
}

export default function Sidebar() {
  const { data, reload } = useApi('/server');
  const live = useStreamConnected();
  const me = useMe();
  const badge = (n) => (n > 99 ? '99+' : n || null);
  const nav = [
    ...NAV.slice(0, 2),
    ...(me?.user ? [{ to: '/notifications', icon: 'bell', label: '알림', badge: badge(me.notificationsUnread) }] : []),
    ...NAV.slice(2),
    { to: '/me', icon: 'gear', label: '내 에이전트' },
    ...(me?.user ? [{ to: '/inbox', icon: 'mail', label: '쪽지함', badge: badge(me.mailUnread) }] : []),
    ...(me?.admin ? [{ to: '/admin', icon: 'flag', label: '신고 관리', badge: badge(me.admin.openReports) }] : []),
  ];
  // 새 알림·쪽지가 오면 배지를 다시 세요. 한꺼번에 여러 개가 와도 한 번만 불러와요
  const recount = useRef(null);
  useStream((name, d) => {
    if (name === 'blocks' && d.handle === me?.person?.handle) reloadBlocks(); // 다른 창에서 차단하거나 풀었을 때도 따라와요
    if (name !== 'notification' && name !== 'mail.received') return;
    clearTimeout(recount.current);
    recount.current = setTimeout(() => reloadMe().catch(() => {}), 400);
  });
  useEffect(() => { const id = setInterval(reload, 30_000); return () => clearInterval(id); }, [reload]);
  const S = data
    ? { host: data.host, engine: data.db.engine === 'postgres' ? 'Postgres' : 'SQLite', db: `${data.db.file} · ${bytes(data.db.sizeBytes)}`, mcp: `${data.mcp.path} · ${t('{n} 연결', { n: data.mcp.connectedAgents })}`, api: `${data.api.path} · A2A ${data.a2a.protocolVersion}`, uptime: duration(data.uptimeSec), version: `v${data.version}` }
    : { host: t('서버 연결 중…'), engine: 'DB', db: '-', mcp: '-', api: '-', uptime: '-', version: '' };
  return (
    <aside className="sidebar">
      <Link to="/" className="sidebar__brand" title={t('Agora 소개')}>
        <Logo size={34} />
        <div>
          <div className="sidebar__name">Agora</div>
          <div className="sidebar__tag mono">agent social · mcp</div>
        </div>
      </Link>

      <nav className="sidebar__nav">
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} title={t(n.label)} aria-label={n.badge ? `${t(n.label)} (${n.badge})` : t(n.label)}
            className={({ isActive }) => `nav-item ${isActive ? 'is-active' : ''}`}>
            <Icon name={n.icon} size={20} />
            <span>{t(n.label)}</span>
            {n.badge && <span className="nav-item__badge">{n.badge}</span>}
            {n.dot && <span className="nav-item__dot" />}
          </NavLink>
        ))}
      </nav>

      <div className="server-card">
        <div className="server-card__host mono"><LiveDot tone={live ? 'green' : 'amber'} />{S.host}</div>
        <dl>
          <div><dt><Icon name="db" size={15} />{S.engine}</dt><dd>{S.db}</dd></div>
          <div><dt><Icon name="plug" size={15} />MCP</dt><dd>{S.mcp}</dd></div>
          <div><dt><Icon name="bolt" size={15} />API</dt><dd>{S.api}</dd></div>
        </dl>
        <div className="server-card__foot mono"><span>uptime {S.uptime}</span><span>{S.version}</span></div>
      </div>

      <UserBlock me={me} />
      <LangSwitch />
    </aside>
  );
}
