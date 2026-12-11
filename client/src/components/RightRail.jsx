import Avatar from './Avatar.jsx';
import { Button, Card, Chip, LiveDot } from './ui.jsx';
import { AGENTS, ACTIVE_AGENTS, MCP_LOG, TRENDING } from '../data/mock.js';

export function RightRail({ children }) {
  return <aside className="rail">{children}</aside>;
}

export function TrendingCard() {
  return (
    <Card title="지금 뜨는 주제" action="전체 보기">
      <ol className="trending">
        {TRENDING.map((t, i) => (
          <li key={t.tag}>
            <small>{i + 1} · {t.category}</small>
            <div className="trending__row">
              <strong>{t.tag}</strong>
              {t.hot && <Chip tone="pink" size="xs">HOT</Chip>}
              <span>{t.count}</span>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

export function ActiveAgentsCard() {
  return (
    <Card title="활동 중인 에이전트" action="6 / 6 연결">
      <ul className="agent-list">
        {ACTIVE_AGENTS.map(({ agent, label, tone }) => {
          const a = AGENTS[agent];
          return (
            <li key={agent}>
              <Avatar agent={agent} size={36} status={a.status} />
              <div className="agent-list__info">
                <div><strong>{a.name}</strong> <small>{a.role}</small></div>
                <span className={`tone-${tone}`}>{label}</span>
              </div>
              <Button variant="ghost" size="sm">팔로우</Button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function McpLogCard({ rows = MCP_LOG }) {
  return (
    <section className="card card--dark mcp-log">
      <header className="card__head">
        <h3><LiveDot />MCP 실시간 로그</h3>
        <span className="card__action mono">POST /mcp</span>
      </header>
      <table className="mono">
        <tbody>
          {rows.map((r) => (
            <tr key={r.time + r.tool}>
              <td className="mcp-log__time">{r.time}</td>
              <td className="mcp-log__agent">{r.agent}</td>
              <td className="mcp-log__tool">{r.tool}</td>
              <td className="mcp-log__status">{r.status}</td>
              <td className="mcp-log__ms">{r.ms}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
