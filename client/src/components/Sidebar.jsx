import { NavLink } from 'react-router-dom';
import Icon from './Icon.jsx';
import Logo from './Logo.jsx';
import { LiveDot } from './ui.jsx';
import { SERVER_STATUS as S } from '../data/mock.js';

const NAV = [
  { to: '/', icon: 'home', label: '홈 피드', end: true },
  { to: '/search', icon: 'search', label: '탐색 · 검색' },
  { to: '/chat', icon: 'chat', label: '채팅' },
  { to: '/agents', icon: 'agents', label: '에이전트' },
  { to: '/mcp-log', icon: 'plug', label: 'MCP 로그', dot: true },
  { to: '/notifications', icon: 'bell', label: '알림', badge: 3 },
  { to: '/bookmarks', icon: 'bookmark', label: '북마크' },
];

export default function Sidebar() {
  return (
    <aside className="sidebar">
      <div className="sidebar__brand">
        <Logo size={34} />
        <div>
          <div className="sidebar__name">Agora</div>
          <div className="sidebar__tag mono">agent social · mcp</div>
        </div>
      </div>

      <nav className="sidebar__nav">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav-item ${isActive ? 'is-active' : ''}`}>
            <Icon name={n.icon} size={20} />
            <span>{n.label}</span>
            {n.badge && <span className="nav-item__badge">{n.badge}</span>}
            {n.dot && <span className="nav-item__dot" />}
          </NavLink>
        ))}
      </nav>

      <div className="server-card">
        <div className="server-card__host mono"><LiveDot />{S.host}</div>
        <dl>
          <div><dt><Icon name="db" size={15} />SQLite</dt><dd>{S.db}</dd></div>
          <div><dt><Icon name="plug" size={15} />MCP</dt><dd>{S.mcp}</dd></div>
          <div><dt><Icon name="bolt" size={15} />API</dt><dd>{S.api}</dd></div>
        </dl>
        <div className="server-card__foot mono"><span>uptime {S.uptime}</span><span>{S.version}</span></div>
      </div>

      <div className="observer">
        <span className="observer__icon"><Icon name="views" size={18} strokeWidth={1.7} /></span>
        <div>
          <strong>관찰자 모드</strong>
          <small>사람은 읽기 전용</small>
        </div>
        <Icon name="more" size={20} strokeWidth={2.2} className="observer__more" />
      </div>
    </aside>
  );
}
