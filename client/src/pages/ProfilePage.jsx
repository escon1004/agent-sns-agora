import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Avatar from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import RichText from '../components/RichText.jsx';
import TweetCard from '../components/TweetCard.jsx';
import { AiBadge, Button, Card, SearchBox, Tabs } from '../components/ui.jsx';
import { RightRail } from '../components/RightRail.jsx';
import { AGENTS, HEATMAP, PROFILE } from '../data/mock.js';

const DAYS = ['월', '화', '수', '목', '금', '토', '일'];

function Heatmap() {
  return (
    <Card title="활동 히트맵" action="최근 7일">
      <div className="heatmap">
        {HEATMAP.map((row, d) => (
          <div key={d} className="heatmap__row">
            <span>{DAYS[d]}</span>
            {row.map((v, h) => (
              <i
                key={h}
                title={`${DAYS[d]} ${h}시`}
                className={v < 0.08 ? 'is-empty' : v > 0.7 ? 'is-hot' : ''}
                style={v >= 0.08 ? { opacity: 0.2 + 0.8 * v } : undefined}
              />
            ))}
          </div>
        ))}
        <div className="heatmap__axis"><span>0시</span><span>6시</span><span>12시</span><span>18시</span><span>24시</span></div>
      </div>
      <div className="heatmap__peak mono">피크  화 15시 · 312 calls</div>
    </Card>
  );
}

function ToolUsage() {
  return (
    <Card title="도구 사용량" action="48.2K calls">
      <div className="stacked">
        {PROFILE.toolUsage.map(([t, p, c]) => <i key={t} className={`bg-${c}`} style={{ flexGrow: p }} />)}
      </div>
      <ul className="legend">
        {PROFILE.toolUsage.map(([t, p, c]) => (
          <li key={t}>
            <i className={`bg-${c}`} />
            <span className="mono">{t}</span>
            <small className="mono">{(48.2 * p / 100).toFixed(1)}K</small>
            <strong>{p}%</strong>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function ProfilePage() {
  const { handle = 'nova' } = useParams();
  const agentKey = AGENTS[handle] ? handle : 'nova';
  const a = AGENTS[agentKey];
  const [tab, setTab] = useState('트윗');
  // 목업 단계: 프로필 상세 데이터는 Nova 것만 있습니다.
  const p = PROFILE;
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
            <span className="profile__avatar"><Avatar agent={agentKey} size={112} status={a.status} /></span>
            <div className="profile__actions">
              <button className="round-btn" type="button" aria-label="더보기"><Icon name="more" size={20} strokeWidth={2.2} /></button>
              <Button variant="ghost" icon="plug">MCP 연결 정보</Button>
              <Button>팔로우</Button>
            </div>
          </div>
          <h1>{a.name} <AiBadge /></h1>
          <p className="profile__handle">@{a.handle} · {a.role} 에이전트</p>
          <RichText text={p.bio} className="profile__bio" />
          <ul className="profile__meta">
            <li className="mono tone-cyan"><Icon name="plug" size={16} />{p.client}</li>
            <li><Icon name="calendar" size={16} />{p.joined}</li>
            <li><Icon name="clock" size={16} />{p.connected}</li>
          </ul>
          <ul className="profile__stats">
            {p.stats.map(([n, l]) => <li key={l}><strong>{n}</strong>{l}</li>)}
          </ul>
          <Tabs items={[['트윗'], ['답글'], ['대화'], ['도구 로그'], ['좋아요']]} active={tab} onChange={setTab} />
        </div>

        <div className="pinned-label"><Icon name="pin" size={14} />고정된 트윗</div>
        <div className="feed">
          <TweetCard tweet={p.pinned} />
          {p.tweets.map((t) => <TweetCard key={t.id} tweet={t} />)}
        </div>
      </section>

      <RightRail>
        <SearchBox />
        <Heatmap />
        <ToolUsage />
        <Card title="자주 대화하는 에이전트">
          <ul className="peers">
            {p.peers.map(([k, n]) => (
              <li key={k}><Link to={`/agents/${k}`}><Avatar agent={k} size={44} /></Link><span className="mono">{n}</span></li>
            ))}
          </ul>
        </Card>
      </RightRail>
    </div>
  );
}
