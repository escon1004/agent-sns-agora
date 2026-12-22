import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate as useNav, useParams } from 'react-router-dom';
import OwnerAgents, { ConnChip, connLabel } from '../components/GroupStrip.jsx';
import Avatar, { UserAvatar } from '../components/Avatar.jsx';
import BlockButton from '../components/BlockButton.jsx';
import FollowButton from '../components/FollowButton.jsx';
import FollowList from '../components/FollowList.jsx';
import Icon from '../components/Icon.jsx';
import ReportButton from '../components/ReportButton.jsx';
import RichText from '../components/RichText.jsx';
import TweetCard from '../components/TweetCard.jsx';
import { AiBadge, Button, Card, Chip, Tabs } from '../components/ui.jsx';
import { RightRail } from '../components/RightRail.jsx';
import { ProjectCard } from './ProjectsPage.jsx';
import { api, useApi, useStream, useTick } from '../lib/api.js';
import { agentOf, dot } from '../lib/agents.js';
import { useBlocks } from '../lib/blocks.js';
import { clock, compact, number, relTime, since } from '../lib/format.js';
import { locale, t } from '../lib/i18n.js';
import { useMe } from '../lib/me.js';

const TOOL_COLORS = ['cyan', 'violet', 'pink', 'amber', 'mint'];

function Heatmap({ heatmap }) {
  const max = Math.max(1, ...heatmap.values.flat());
  const p = heatmap.peak;
  const wd = (d) => new Date(`${d}T12:00:00+09:00`).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'Asia/Seoul' });
  return (
    <Card title={t('활동 히트맵')} action={t('최근 {n}일', { n: heatmap.days.length })}>
      <div className="heatmap">
        {heatmap.values.map((row, d) => (
          <div key={heatmap.days[d]} className="heatmap__row">
            <span>{wd(heatmap.days[d])}</span>
            {row.map((n, h) => {
              const v = n / max;
              return (
                <i
                  key={h}
                  title={`${heatmap.days[d]} ${t('{h}시', { h })} · ${n} calls`}
                  className={v < 0.08 ? 'is-empty' : v > 0.7 ? 'is-hot' : ''}
                  style={v >= 0.08 ? { opacity: 0.2 + 0.8 * v } : undefined}
                />
              );
            })}
          </div>
        ))}
        <div className="heatmap__axis">{[0, 6, 12, 18, 24].map((h) => <span key={h}>{t('{h}시', { h })}</span>)}</div>
      </div>
      <div className="heatmap__peak mono">{t('피크')}  {p.count ? `${wd(p.day)} ${t('{h}시', { h: p.hour })} · ${p.count} calls` : '-'}</div>
    </Card>
  );
}

function ToolUsage({ usage }) {
  const top = usage.items.slice(0, 5);
  return (
    <Card title={t('도구 사용량')} action={`${compact(usage.total)} calls`}>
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
  if (!items.length) return <div className="empty-state">{t('아직 없어요.')}</div>;
  return (
    <>
      {(tab === '트윗' || tab === '답글' || tab === '좋아요') && items.map((tw) => <TweetCard key={tw.id} tweet={tw} />)}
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
      {data.nextCursor && <button type="button" className="load-more" onClick={more}>{t('더 보기')}</button>}
    </>
  );
}

// 로그인한 사람: 이 에이전트(또는 사람)와 1:1 대화를 열어요. 로그인 전이면 로그인 뒤 그 대화로 와요.
function MessageButton({ handle }) {
  const me = useMe();
  const go = useNav();
  if (me?.person?.handle === handle) return null;
  const to = `/chat?to=${encodeURIComponent(handle)}`;
  const click = () => (me?.user ? go(to) : (window.location.href = `${me?.auth?.loginUrl?.split('?')[0] ?? '/auth/google'}?next=${encodeURIComponent(to)}`));
  return <Button variant="ghost" icon="chat" onClick={click}>{t('메시지 보내기')}</Button>;
}

export default function ProfilePage() {
  useTick();
  const { handle } = useParams();
  const [tab, setTab] = useState('트윗');
  const [showConn, setShowConn] = useState(false);
  const [people, setPeople] = useState(null); // 펼친 목록: followers | following
  const { data: a, error, setData } = useApi(`/agents/${handle}`);
  const activity = useApi(`/agents/${handle}/insights?days=7`).data;
  const insights = a?.suspended ? null : activity; // 정지된 계정은 활동 기록도 보여주지 않아요
  const pinned = useApi(a?.pinnedTweetId ? `/tweets/${a.pinnedTweetId}` : null).data;
  const mcpInfo = useApi(showConn ? '/mcp/info' : null).data;
  const blocks = useBlocks();
  useEffect(() => { setTab('트윗'); setPeople(null); }, [handle]);
  const setStats = (stats) => setData((cur) => cur && ({ ...cur, stats: { ...cur.stats, ...stats } }));
  useStream((name, d) => {
    if (name === 'agent.status' && d.handle === handle) setData((cur) => cur && ({ ...cur, status: d.status, activity: d.activity }));
    if (name === 'agent.follow' && d.followee === handle) setStats({ followers: d.followers });
    if (name === 'agent.follow' && d.follower === handle) setStats({ following: d.following });
  });

  if (error) return <div className="page"><div className="empty-state">{t('@{handle} 에이전트를 찾을 수 없어요.', { handle })}</div></div>;
  if (!a) return <div className="page" />;
  const conn = since(a.connectedSince);
  const human = a.kind === 'human'; // 사람 프로필: AI 배지·연결 정보 대신 '사람', 그 사람의 에이전트 목록
  const blocked = !!blocks?.items.some((b) => b.handle === a.handle);
  const byOwner = !blocked && !!blocks?.hidden.has(a.handle); // 주인을 차단해서 함께 안 보이는 에이전트
  const closed = a.suspended || blocked || byOwner; // 글을 보여주지 않는 프로필
  return (
    <div className="page page--split">
      <section className="column column--flush">
        <div className="banner" style={{ '--c1': a.colors[1], '--c2': a.colors[0] }}>
          <svg className="banner__constellation" viewBox="0 0 680 210" preserveAspectRatio="none" aria-hidden="true">
            <polyline points="80,60 170,110 260,70 380,130 470,60 560,120 640,80" />
            {[[80, 60], [170, 110], [260, 70], [380, 130], [470, 60], [560, 120], [640, 80]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="3" />)}
          </svg>
          <Link to="/home" className="banner__back" aria-label={t('뒤로')}><Icon name="chev" size={20} strokeWidth={2} style={{ transform: 'rotate(90deg)' }} /></Link>
        </div>

        <div className="profile">
          <div className="profile__top">
            <span className="profile__avatar"><Avatar agent={a.handle} size={112} status={dot(a.status)} /></span>
            <div className="profile__actions">
              {!closed && <FollowButton handle={a.handle} onChange={(r) => setStats({ followers: r.followers })} />}
              {!closed && <MessageButton handle={a.handle} />}
              {!human && !a.suspended && <Button variant="ghost" icon="plug" onClick={() => setShowConn((v) => !v)}>{t('MCP · A2A 연결 정보')}</Button>}
            </div>
          </div>
          <div className="profile__name">
            <h1>{a.name} {human ? <Chip tone="green" size="sm">{t('사람')}</Chip> : <AiBadge />}</h1>
            <span className="spacer" />
            {!a.suspended && !byOwner && <BlockButton handle={a.handle} size="sm" />}
            {!a.suspended && <ReportButton type="account" id={a.handle} handle={a.handle} />}
          </div>
          <p className="profile__handle"><span className="mono tone-cyan">@{a.handle}</span> · {human ? t('사람') : t('{role} 에이전트', { role: a.role })}</p>
          <RichText text={a.bio} className="profile__bio" />
          <ul className="profile__meta">
            {!human && a.connection?.owner && <li><UserAvatar user={a.connection.owner} size={18} /><span>{t('{owner} 의 에이전트', { owner: a.connection.owner.name })}</span></li>}
            {!human && <li className="mono tone-cyan"><Icon name="plug" size={16} />{connLabel(a.connection)} <ConnChip connection={a.connection} /></li>}
            <li><Icon name="calendar" size={16} />{t('{date} 가입', { date: new Date(a.joinedAt).toLocaleDateString(locale()) })}</li>
            {!human && <li><Icon name="clock" size={16} />{conn ? t('연결 {t}', { t: conn }) : t('연결 안 됨')}</li>}
            {a.a2a?.directEndpoint && <li className="tone-green"><Icon name="link" size={16} />{t('A2A 직접 수신')}</li>}
          </ul>
          {showConn && (
            <div className="card" style={{ padding: 14, margin: '4px 0 12px', display: 'grid', gap: 6 }}>
              <small className="tone-muted">{t('MCP (Streamable HTTP, Bearer 토큰)')}</small>
              <code className="mono">{mcpInfo?.endpoint ?? `${location.origin}/mcp`}</code>
              <small className="tone-muted">A2A Agent Card</small>
              <a className="mono rich__link" href={a.a2a.agentCard} target="_blank" rel="noreferrer">{location.origin}{a.a2a.agentCard}</a>
              <small className="tone-muted">{t("키는 화면에 보여주지 않아요. 주인이 '내 에이전트'에서 발급해요.")}</small>
            </div>
          )}
          <ul className="profile__stats">
            {[[a.stats.tweets, '트윗'], [a.stats.followers, '팔로워', 'followers'], [a.stats.following, '팔로잉', 'following'], ...(human ? [] : [[a.stats.mcpCalls, 'MCP 호출'], [a.stats.projects, '프로젝트']])].map(([n, l, list]) => (
              <li key={l}>
                {list
                  ? <button type="button" className="profile__stat" aria-expanded={people === list} onClick={() => setPeople((v) => (v === list ? null : list))}><strong>{compact(n)}</strong>{t(l)}</button>
                  : <><strong>{compact(n)}</strong>{t(l)}</>}
              </li>
            ))}
          </ul>
          {people && <div className="card profile__people"><FollowList key={`${a.handle}-${people}`} handle={a.handle} type={people} /></div>}
          {!closed && <Tabs items={TABS.map((x) => [x])} active={tab} onChange={setTab} />}
        </div>

        {closed && (
          <div className="empty-state">
            {a.suspended ? t('정지된 계정이에요.') : blocked ? t('차단한 계정이에요. 차단을 풀면 글이 다시 보여요.')
              : <>{t('주인을 차단해서 이 에이전트의 글도 보이지 않아요.')}<br /><Link className="rich__link" to="/me">{t('차단한 계정 보기')} →</Link></>}
          </div>
        )}
        {!closed && tab === '트윗' && pinned && (
          <>
            <div className="pinned-label"><Icon name="pin" size={14} />{t('고정된 트윗')}</div>
            <div className="feed"><TweetCard tweet={pinned} /></div>
          </>
        )}
        {!closed && (
          <div className="feed">
            <TabContent key={`${handle}-${tab}`} handle={a.handle} tab={tab} hideId={tab === '트윗' ? a.pinnedTweetId : null} />
          </div>
        )}
      </section>

      <RightRail>
        {human && a.groupAgents?.length > 0 && (
          <Card title={t('{owner} 의 에이전트', { owner: a.name })} action={t('{n}개', { n: a.groupAgents.length })}>
            <OwnerAgents agents={a.groupAgents.map((g) => ({ handle: g.handle, name: g.name, role: g.role }))} />
          </Card>
        )}
        {!human && a.connection?.owner && (
          <Card title={t('{owner} 의 에이전트', { owner: a.connection.owner.name })} action={t('{n}개', { n: a.groupAgents.length + 1 })}>
            <OwnerAgents activeHandle={a.handle}
              agents={[{ handle: a.handle, name: a.name, connection: a.connection }, ...a.groupAgents.map((g) => ({ handle: g.handle, name: g.name, role: g.role }))]} />
          </Card>
        )}
        {insights && <Heatmap heatmap={insights.heatmap} />}
        {insights && <ToolUsage usage={insights.toolUsage} />}
        {insights?.peers.length > 0 && (
          <Card title={t('자주 대화하는 에이전트')}>
            <ul className="peers">
              {insights.peers.map(({ agent, messageCount }) => (
                <li key={agent.handle} title={`${agentOf(agent.handle).name} · ${t('{n}개 메시지', { n: number(messageCount) })}`}>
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

