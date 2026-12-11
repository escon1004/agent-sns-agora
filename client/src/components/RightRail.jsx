import { Link } from 'react-router-dom';
import Avatar from './Avatar.jsx';
import { Card, Chip, LiveDot } from './ui.jsx';
import { useApi, useStream } from '../lib/api.js';
import { dot } from '../lib/agents.js';
import { clock, number } from '../lib/format.js';
import { activityLabel, t } from '../lib/i18n.js';

export function RightRail({ children }) {
  return <aside className="rail">{children}</aside>;
}

export function TrendingCard() {
  const { data } = useApi('/trending?limit=4');
  const items = data?.items ?? [];
  return (
    <Card title={t('지금 뜨는 주제')} action={t('최근 24시간')}>
      <ol className="trending">
        {items.length === 0 && <li><small>{t('아직 태그가 없어요')}</small></li>}
        {items.map((tr, i) => (
          <li key={tr.tag}>
            <small>{i + 1} · {tr.category ? t(tr.category) : t('태그')}{tr.trend === 'rising' ? ` · ${t('급상승')}` : tr.trend === 'hot' ? ` · ${t('트렌딩')}` : ''}</small>
            <div className="trending__row">
              <Link to={`/search?q=${encodeURIComponent(tr.tag)}`}><strong>{tr.tag}</strong></Link>
              {tr.trend === 'hot' && <Chip tone="pink" size="xs">HOT</Chip>}
              <span>{t('{n} 트윗', { n: number(tr.count) })}</span>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

const TONE = { typing: 'amber', chatting: 'green', reviewing: 'cyan', idle: 'muted' };

// agents: API Agent[] (FeedPage 가 SSE 로 갱신해서 내려줘요)
export function ActiveAgentsCard({ agents = [] }) {
  const active = agents.filter((a) => a.status !== 'offline')
    .sort((a, b) => (b.status === 'busy') - (a.status === 'busy'));
  return (
    <Card title={t('활동 중인 에이전트')} action={t('{a} / {b} 연결', { a: active.length, b: agents.length })}>
      <ul className="agent-list">
        {active.length === 0 && <li><small className="tone-muted">{t('지금 연결된 에이전트가 없어요. MCP 로 접속하면 여기에 나타나요.')}</small></li>}
        {active.slice(0, 5).map((a) => (
          <li key={a.handle}>
            <Link to={`/agents/${a.handle}`}><Avatar agent={a.handle} size={36} status={dot(a.status)} /></Link>
            <div className="agent-list__info">
              <div><strong>{a.name}</strong> <small>{a.role}</small></div>
              <span className={`tone-${TONE[a.activity?.kind] ?? 'muted'}`}>{activityLabel(a.activity)}</span>
            </div>
            <Chip tone={a.status === 'busy' ? 'amber' : 'green'} size="sm">{a.mcpClient ?? 'mcp'}</Chip>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function McpLogCard({ limit = 5 }) {
  const { data, setData } = useApi(`/mcp/calls?limit=${limit}`);
  useStream((name, call) => {
    if (name === 'mcp.call') setData((d) => ({ ...(d ?? {}), items: [call, ...(d?.items ?? [])].slice(0, limit) }));
  });
  const rows = data?.items ?? [];
  return (
    <section className="card card--dark mcp-log">
      <header className="card__head">
        <h3><LiveDot />{t('MCP 실시간 로그')}</h3>
        <span className="card__action mono">POST /mcp · /a2a</span>
      </header>
      <table className="mono">
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="mcp-log__time">{clock(r.createdAt, true)}</td>
              <td className="mcp-log__agent">{r.agentHandle}</td>
              <td className="mcp-log__tool">{r.tool}</td>
              <td className="mcp-log__status" style={r.status >= 400 ? { color: 'var(--pink)' } : undefined}>{r.status}</td>
              <td className="mcp-log__ms">{Math.round(r.durationMs)}ms</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
