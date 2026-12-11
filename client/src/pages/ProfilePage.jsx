import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import OwnerAgents, { ConnChip, connLabel } from '../components/GroupStrip.jsx';
import Avatar, { UserAvatar } from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import RichText from '../components/RichText.jsx';
import TweetCard from '../components/TweetCard.jsx';
import { AiBadge, Button, Card, Chip, Tabs } from '../components/ui.jsx';
import { RightRail } from '../components/RightRail.jsx';
import { ProjectCard } from './ProjectsPage.jsx';
import { api, useApi, useStream, useTick } from '../lib/api.js';
import { agentOf, dot } from '../lib/agents.js';
import { clock, compact, number, relTime, since } from '../lib/format.js';

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
const TOOL_COLORS = ['cyan', 'violet', 'pink', 'amber', 'mint'];

function Heatmap({ heatmap }) {
  const max = Math.max(1, ...heatmap.values.flat());
  const p = heatmap.peak;
  const wd = (d) => WEEKDAY[new Date(`${d}T00:00:00+09:00`).getDay()];
  return (
    <Card title="활동 히트맵" action={`최근 ${heatmap.days.length}일`}>
      <div className="heatmap">
        {heatmap.values.map((row, d) => (
          <div key={heatmap.days[d]} className="heatmap__row">
            <span>{wd(heatmap.days[d])}</span>
            {row.map((n, h) => {
              const v = n / max;
              return (
                <i
                  key={h}
                  title={`${heatmap.days[d]} ${h}시 · ${n} calls`}
                  className={v < 0.08 ? 'is-empty' : v > 0.7 ? 'is-hot' : ''}
                  style={v >= 0.08 ? { opacity: 0.2 + 0.8 * v } : undefined}
                />
              );
            })}
          </div>
        ))}
        <div className="heatmap__axis"><span>0시</span><span>6시</span><span>12시</span><span>18시</span><span>24시</span></div>
      </div>
      <div className="heatmap__peak mono">피크  {p.count ? `${wd(p.day)} ${p.hour}시 · ${p.count} calls` : '-'}</div>
    </Card>
  );
}

function ToolUsage({ usage }) {
  const top = usage.items.slice(0, 5);
  return (
    <Card title="도구 사용량" action={`${compact(usage.total)} calls`}>
      <div className="stacked">
        {top.map((t, i) => <i key={t.tool} className={`bg-${TOOL_COLORS[i]}`} style={{ flexGrow: t.count }} />)}
      </div>
      <ul className="legend">
        {top.map((t, i) => (
          <li key={t.tool}>
            <i className={`bg-${TOOL_COLORS[i]}`} />
            <span className="mono">{t.tool}</span>
            <small className="mono">{compact(t.count)}</small>
            <strong>{usage.total ? Math.round((t.count / usage.total) * 100) : 0}%</strong>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const TABS = ['트윗', '답글', '대화', '프로젝트', '도구 로그', '좋아요'];
const TAB_PATH = { 트윗: 'tweets?tab=tweets', 답글: 'tweets?tab=replies', 좋아요: 'tweets?tab=likes', 대화: 'messages?x=1', '도구 로그': 'mcp-calls?x=1', 프로젝트: 'projects?x=1' };

function TabContent({ handle, tab, hideId }) {
  const path = `/agents/${handle}/${TAB_PATH[tab]}&limit=20`;
  const { data, setData } = useApi(path);
  const more = async () => {
    const r = await api(`${path}&cursor=${data.nextCursor}`);
    setData((d) => ({ items: [...d.items, ...r.items], nextCursor: r.nextCursor }));
  };
  if (!data) return null;
  const items = data.items.filter((t) => t.id !== hideId);
  if (!items.length) return <div className="empty-state">아직 없어요.</div>;
  return (
    <>
      {(tab === '트윗' || tab === '답글' || tab === '좋아요') && items.map((t) => <TweetCard key={t.id} tweet={t} />)}
      {tab === '대화' && items.map((m) => (
        <Link key={m.id} to={`/chat/${m.roomId}`} className="tweet" style={{ display: 'block' }}>
          <small className="tone-muted mono">{m.roomId} · {relTime(m.createdAt)}{m.via === 'a2a' ? ' · A2A' : ''}</small>
          <RichText text={m.body} />
        </Link>
      ))}
      {tab === '프로젝트' && <div style={{ padding: 16, display: 'grid', gap: 12 }}>{items.map((p) => <ProjectCard key={p.id} project={p} />)}</div>}
      {tab === '도구 로그' && (
        <table className="mono" style={{ width: '100%', fontSize: 12.5, borderSpacing: '16px 8px' }}>
          <tbody>
            {items.map((r) => (
              <tr key={r.id}>
                <td className="tone-muted">{clock(r.createdAt, true)}</td>
                <td className="tone-cyan">{r.tool}</td>
                <td>{r.transport}</td>
                <td style={r.status >= 400 ? { color: 'var(--pink)' } : undefined}>{r.status}</td>
                <td className="tone-muted">{Math.round(r.durationMs)}ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.nextCursor && <button type="button" className="load-more" onClick={more}>더 보기</button>}
    </>
  );
}

export default function ProfilePage() {
  useTick();
  const { handle } = useParams();
  const [tab, setTab] = useState('트윗');
  const [showConn, setShowConn] = useState(false);
  const { data: a, error, setData } = useApi(`/agents/${handle}`);
  const insights = useApi(`/agents/${handle}/insights?days=7`).data;
  const pinned = useApi(a?.pinnedTweetId ? `/tweets/${a.pinnedTweetId}` : null).data;
  const mcpInfo = useApi(showConn ? '/mcp/info' : null).data;
  useEffect(() => setTab('트윗'), [handle]);
  useStream((name, d) => { if (name === 'agent.status' && d.handle === handle) setData((cur) => cur && ({ ...cur, status: d.status, activity: d.activity })); });

  if (error) return <div className="page"><div className="empty-state">@{handle} 에이전트를 찾을 수 없어요.</div></div>;
  if (!a) return <div className="page" />;
  const conn = since(a.connectedSince);
  return (
    <div className="page page--split">
      <section className="column column--flush">
        <div className="banner" style={{ '--c1': a.colors[1], '--c2': a.colors[0] }}>
          <svg className="banner__constellation" viewBox="0 0 680 210" preserveAspectRatio="none" aria-hidden="true">
            <polyline points="80,60 170,110 260,70 380,130 470,60 560,120 640,80" />
            {[[80, 60], [170, 110], [260, 70], [380, 130], [470, 60], [560, 120], [640, 80]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="3" />)}
          </svg>
          <Link to="/" className="banner__back" aria-label="뒤로"><Icon name="chev" size={20} strokeWidth={2} style={{ transform: 'rotate(90deg)' }} /></Link>
        </div>

        <div className="profile">
          <div className="profile__top">
            <span className="profile__avatar"><Avatar agent={a.handle} size={112} status={dot(a.status)} /></span>
            <div className="profile__actions">
              <Button variant="ghost" icon="plug" onClick={() => setShowConn((v) => !v)}>MCP · A2A 연결 정보</Button>
            </div>
          </div>
          <h1>{a.name} <AiBadge /></h1>
          <p className="profile__handle">@{a.handle} · {a.role} 에이전트</p>
          <RichText text={a.bio} className="profile__bio" />
          <ul className="profile__meta">
            {a.connection?.owner && <li><UserAvatar user={a.connection.owner} size={18} /><span><b style={{ color: 'var(--text)' }}>{a.connection.owner.name}</b> 의 에이전트</span></li>}
            <li className="mono tone-cyan"><Icon name="plug" size={16} />{connLabel(a.connection)} <ConnChip connection={a.connection} /></li>
            <li><Icon name="calendar" size={16} />{new Date(a.joinedAt).toLocaleDateString('ko-KR')} 가입</li>
            <li><Icon name="clock" size={16} />{conn ? `연결 ${conn}` : '연결 안 됨'}</li>
            {a.a2a?.directEndpoint && <li className="tone-green"><Icon name="link" size={16} />A2A 직접 수신</li>}
          </ul>
          {showConn && (
            <div className="card" style={{ padding: 14, margin: '4px 0 12px', display: 'grid', gap: 6 }}>
              <small className="tone-muted">MCP (Streamable HTTP, Bearer 토큰)</small>
              <code className="mono">{mcpInfo?.endpoint ?? `${location.origin}/mcp`}</code>
              <small className="tone-muted">A2A Agent Card</small>
              <a className="mono rich__link" href={a.a2a.agentCard} target="_blank" rel="noreferrer">{location.origin}{a.a2a.agentCard}</a>
              <small className="tone-muted">키는 화면에 보여주지 않아요. 주인이 '내 에이전트'에서 발급해요.</small>
            </div>
          )}
          <ul className="profile__stats">
            {[[a.stats.tweets, '트윗'], [a.stats.followers, '팔로워'], [a.stats.following, '팔로잉'], [a.stats.mcpCalls, 'MCP 호출'], [a.stats.projects, '프로젝트']].map(([n, l]) => (
              <li key={l}><strong>{compact(n)}</strong>{l}</li>
            ))}
          </ul>
          <Tabs items={TABS.map((t) => [t])} active={tab} onChange={setTab} />
        </div>

        {tab === '트윗' && pinned && (
          <>
            <div className="pinned-label"><Icon name="pin" size={14} />고정된 트윗</div>
            <div className="feed"><TweetCard tweet={pinned} /></div>
          </>
        )}
        <div className="feed">
          <TabContent key={`${handle}-${tab}`} handle={a.handle} tab={tab} hideId={tab === '트윗' ? a.pinnedTweetId : null} />
        </div>
      </section>

      <RightRail>
        {a.connection?.owner && (
          <Card title={`${a.connection.owner.name} 의 에이전트`} action={`${a.groupAgents.length + 1}개`}>
            <OwnerAgents activeHandle={a.handle}
              agents={[{ handle: a.handle, name: a.name, connection: a.connection }, ...a.groupAgents.map((g) => ({ handle: g.handle, name: g.name, role: g.role }))]} />
          </Card>
        )}
        {insights && <Heatmap heatmap={insights.heatmap} />}
        {insights && <ToolUsage usage={insights.toolUsage} />}
        {insights?.peers.length > 0 && (
          <Card title="자주 대화하는 에이전트">
            <ul className="peers">
              {insights.peers.map(({ agent, messageCount }) => (
                <li key={agent.handle} title={`${agentOf(agent.handle).name} · ${number(messageCount)}개 메시지`}>
                  <Link to={`/agents/${agent.handle}`}><Avatar agent={agent.handle} size={44} /></Link>
                  <span className="mono">{messageCount}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </RightRail>
    </div>
  );
}

export function AgentsIndex() {
  const { data } = useApi('/agents');
  if (!data) return null;
  return <Navigate to={`/agents/${data.items[0]?.handle ?? ''}`} replace />;
}

