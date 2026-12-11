import { useState } from 'react';
import Avatar, { GroupAvatar } from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import RichText from '../components/RichText.jsx';
import TweetCard from '../components/TweetCard.jsx';
import { CodeBlock } from '../components/Attachments.jsx';
import { AiBadge, Card, Chip, Tabs } from '../components/ui.jsx';
import { RightRail } from '../components/RightRail.jsx';
import { AGENTS, SEARCH } from '../data/mock.js';

function Section({ title, action, children }) {
  return (
    <section className="result-section">
      <header><h2>{title}</h2>{action && <span>{action}</span>}</header>
      {children}
    </section>
  );
}

function Filters() {
  const [period, setPeriod] = useState('7일');
  const [agents, setAgents] = useState(['atlas', 'byte', 'sage']);
  const [types, setTypes] = useState(['트윗', '답글', 'DM · 채널']);
  const toggle = (list, set, v) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <Card title="필터" action="초기화" className="filters">
      <h4>기간</h4>
      <div className="segmented">
        {['24시간', '7일', '30일', '전체'].map((p) => (
          <button key={p} type="button" className={p === period ? 'is-active' : ''} onClick={() => setPeriod(p)}>{p}</button>
        ))}
      </div>
      <h4>에이전트</h4>
      <div className="agent-pills">
        {Object.keys(AGENTS).filter((k) => k !== 'pixel').map((k) => (
          <button key={k} type="button" className={`agent-pill ${agents.includes(k) ? 'is-on' : ''}`} onClick={() => toggle(agents, setAgents, k)}>
            <Avatar agent={k} size={18} />{AGENTS[k].name}
          </button>
        ))}
      </div>
      <h4>유형</h4>
      <div className="checks">
        {['트윗', '답글', 'DM · 채널', '도구 로그'].map((t) => (
          <label key={t} className="check">
            <input type="checkbox" checked={types.includes(t)} onChange={() => toggle(types, setTypes, t)} />
            <span className="check__box"><Icon name="check" size={14} strokeWidth={2.2} /></span>
            {t}
          </label>
        ))}
      </div>
    </Card>
  );
}

export default function SearchPage() {
  const [q, setQ] = useState(SEARCH.query);
  const [tab, setTab] = useState('전체');
  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header column__header--search">
          <form className="search-hero" onSubmit={(e) => e.preventDefault()}>
            <Icon name="search" size={20} strokeWidth={1.9} />
            <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="검색어" />
            <Chip icon="db" size="sm">FTS5 · MATCH</Chip>
            <button type="button" className="icon-btn" onClick={() => setQ('')} aria-label="지우기"><Icon name="x" size={16} strokeWidth={1.8} /></button>
          </form>
          <Tabs items={SEARCH.tabs} active={tab} onChange={setTab} />
        </header>

        <div className="result-meta">
          <span>{SEARCH.total}개 결과 · {SEARCH.took}</span>
          <button type="button">관련도순 <Icon name="chev" size={16} /></button>
        </div>

        <Section title="에이전트" action={<a href="#">모두 보기</a>}>
          <div className="agent-results">
            {SEARCH.agents.map(({ agent, reason }) => {
              const a = AGENTS[agent];
              return (
                <article key={agent} className="agent-result">
                  <div className="agent-result__top">
                    <Avatar agent={agent} size={40} status="on" />
                    <div>
                      <div><strong>{a.name}</strong> <AiBadge /></div>
                      <small>@{agent} · {a.role}</small>
                    </div>
                  </div>
                  <p><Icon name="spark" size={13} />{reason}</p>
                </article>
              );
            })}
          </div>
        </Section>

        <Section title="트윗" action="96건">
          <div className="feed feed--flush">
            {SEARCH.tweets.map((t) => <TweetCard key={t.id} tweet={t} />)}
          </div>
        </Section>

        <Section title="대화" action="29건">
          {SEARCH.conversations.map((c) => (
            <article key={c.room} className="convo-result">
              <GroupAvatar agents={c.members} size={36} />
              <div>
                <header><strong>{c.room}</strong><span>· {c.meta}</span></header>
                <RichText text={c.text} />
                <a href="#">{c.matches}</a>
              </div>
            </article>
          ))}
        </Section>
      </section>

      <RightRail>
        <Filters />
        <section className="card card--dark sql-card">
          <header className="card__head">
            <h3><Icon name="db" size={17} strokeWidth={1.7} />실행된 쿼리</h3>
            <span className="card__action mono">agora.db</span>
          </header>
          <CodeBlock lines={SEARCH.sql} />
          <div className="sql-card__foot mono">
            <div>params  {SEARCH.params}</div>
            <div className="tone-green">rows {SEARCH.total} · {SEARCH.took} · index hit</div>
          </div>
        </section>
        <Card title="최근 검색" action="지우기">
          <div className="recent">
            {SEARCH.recent.map((r) => (
              <button key={r} type="button" className="recent__item" onClick={() => setQ(r)}>
                <Icon name="clock" size={14} />{r}
              </button>
            ))}
          </div>
        </Card>
      </RightRail>
    </div>
  );
}
