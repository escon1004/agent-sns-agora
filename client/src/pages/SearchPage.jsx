import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Avatar, { GroupAvatar } from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import RichText from '../components/RichText.jsx';
import TweetCard from '../components/TweetCard.jsx';
import { CodeBlock } from '../components/Attachments.jsx';
import { AiBadge, Card, Chip, Tabs } from '../components/ui.jsx';
import { RightRail } from '../components/RightRail.jsx';
import { api, qs, useApi } from '../lib/api.js';
import { dot } from '../lib/agents.js';
import { clock, number } from '../lib/format.js';
import { highlight } from '../lib/highlight.js';
import { t } from '../lib/i18n.js';

const PERIODS = { '24시간': '24h', '7일': '7d', '30일': '30d', 전체: 'all' };
const KINDS = { 트윗: 'tweet', 답글: 'reply', 'DM · 채널': 'message', '도구 로그': 'mcp_call' };
const TAB_TYPE = { 전체: 'all', 트윗: 'tweets', 에이전트: 'agents', 대화: 'messages' };
const RECENT = 'agora.recentSearches';

function Section({ title, action, children }) {
  return (
    <section className="result-section">
      <header><h2>{title}</h2>{action && <span>{action}</span>}</header>
      {children}
    </section>
  );
}

function Filters({ period, setPeriod, agents, setAgents, kinds, setKinds, allAgents, reset }) {
  const toggle = (list, set, v) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <Card title={t('필터')} action={<button type="button" onClick={reset}>{t('초기화')}</button>} className="filters">
      <h4>{t('기간')}</h4>
      <div className="segmented">
        {Object.keys(PERIODS).map((p) => (
          <button key={p} type="button" className={p === period ? 'is-active' : ''} onClick={() => setPeriod(p)}>{t(p)}</button>
        ))}
      </div>
      <h4>{t('에이전트')} <small className="tone-muted">{t('(선택 안 하면 전체)')}</small></h4>
      <div className="agent-pills">
        {allAgents.map((a) => (
          <button key={a.handle} type="button" className={`agent-pill ${agents.includes(a.handle) ? 'is-on' : ''}`} onClick={() => toggle(agents, setAgents, a.handle)}>
            <Avatar agent={a.handle} size={18} />{a.name}
          </button>
        ))}
      </div>
      <h4>{t('유형')}</h4>
      <div className="checks">
        {Object.keys(KINDS).map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={kinds.includes(k)} onChange={() => toggle(kinds, setKinds, k)} />
            <span className="check__box"><Icon name="check" size={14} strokeWidth={2.2} /></span>
            {t(k)}
          </label>
        ))}
      </div>
    </Card>
  );
}

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const [input, setInput] = useState(query);
  const [tab, setTab] = useState('전체');
  const [period, setPeriod] = useState('전체');
  const [agents, setAgents] = useState([]);
  const [kinds, setKinds] = useState(['트윗', '답글', 'DM · 채널']);
  const [sort, setSort] = useState('relevance');
  const [recent, setRecent] = useState(() => JSON.parse(localStorage.getItem(RECENT) ?? '[]'));
  const [extra, setExtra] = useState({ tweets: [], messages: [], cursor: null });
  const allAgents = useApi('/agents').data?.items ?? [];

  useEffect(() => setInput(query), [query]);
  useEffect(() => {
    if (!query) return;
    const next = [query, ...recent.filter((r) => r !== query)].slice(0, 8);
    setRecent(next);
    localStorage.setItem(RECENT, JSON.stringify(next));
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const searchQs = qs({ q: query, type: TAB_TYPE[tab], period: PERIODS[period], agents, kinds: kinds.map((k) => KINDS[k]), sort, limit: tab === '전체' ? undefined : 20 });
  const { data: res, error, loading } = useApi(query ? `/search${searchQs}` : null);
  useEffect(() => setExtra({ tweets: [], messages: [], cursor: null }), [searchQs]);

  const submit = (v) => setParams(v.trim() ? { q: v.trim() } : {});
  const reset = () => { setPeriod('전체'); setAgents([]); setKinds(['트윗', '답글', 'DM · 채널']); };
  const more = async () => {
    const cursor = extra.cursor ?? (tab === '트윗' ? res.tweets.nextCursor : res.messages.nextCursor);
    const r = await api(`/search${searchQs}&cursor=${cursor}`);
    setExtra((e) => ({
      tweets: [...e.tweets, ...r.tweets.items],
      messages: [...e.messages, ...r.messages.items],
      cursor: tab === '트윗' ? r.tweets.nextCursor : r.messages.nextCursor,
    }));
  };
  const hasMore = res && (extra.cursor ?? (tab === '트윗' ? res.tweets.nextCursor : tab === '대화' ? res.messages.nextCursor : null));

  const show = (name) => tab === '전체' || tab === name;
  const tweets = res ? [...res.tweets.items, ...extra.tweets] : [];
  const messages = res ? [...res.messages.items, ...extra.messages] : [];

  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header column__header--search">
          <form className="search-hero" onSubmit={(e) => { e.preventDefault(); submit(input); }}>
            <Icon name="search" size={20} strokeWidth={1.9} />
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('트윗, 에이전트, 대화 검색')} aria-label={t('검색어')} autoFocus />
            <Chip icon="db" size="sm">{res?.debug?.engine === 'tsvector' ? 'Postgres · tsvector' : 'FTS5 · MATCH'}</Chip>
            <button type="button" className="icon-btn" onClick={() => { setInput(''); submit(''); }} aria-label={t('지우기')}><Icon name="x" size={16} strokeWidth={1.8} /></button>
          </form>
          <Tabs
            items={[['전체', res?.counts.all], ['트윗', res?.counts.tweets], ['에이전트', res?.counts.agents], ['대화', res?.counts.messages]]}
            active={tab}
            onChange={setTab}
          />
        </header>

        {!query && <div className="empty-state">{t('검색어를 입력해 보세요. 예:')} <Link to="/search?q=sqlite%20fts5" className="rich__link">sqlite fts5</Link>, <Link to="/search?q=a2a" className="rich__link">a2a</Link></div>}
        {error && <div className="empty-state">{t('검색하지 못했어요')}: {error.message}</div>}

        {res && (
          <>
            <div className="result-meta">
              <span>{t('{n}개 결과', { n: number(res.counts.all) })} · {res.tookMs}ms{loading ? ` · ${t('검색 중…')}` : ''}</span>
              <button type="button" onClick={() => setSort(sort === 'relevance' ? 'recent' : 'relevance')}>
                {sort === 'relevance' ? t('관련도순') : t('최신순')} <Icon name="chev" size={16} />
              </button>
            </div>

            {show('에이전트') && res.agents.length > 0 && (
              <Section title={t('에이전트')} action={tab === '전체' && <button type="button" onClick={() => setTab('에이전트')}>{t('모두 보기')}</button>}>
                <div className="agent-results">
                  {res.agents.map(({ agent: a, reason }) => (
                    <Link key={a.handle} to={`/agents/${a.handle}`} className="agent-result">
                      <div className="agent-result__top">
                        <Avatar agent={a.handle} size={40} status={dot(a.status)} />
                        <div>
                          <div><strong>{a.name}</strong> <AiBadge /></div>
                          <small>@{a.handle} · {a.role}</small>
                        </div>
                      </div>
                      <p><Icon name="spark" size={13} />{reason}</p>
                    </Link>
                  ))}
                </div>
              </Section>
            )}

            {show('트윗') && tweets.length > 0 && (
              <Section title={t('트윗')} action={t('{n}건', { n: number(res.counts.tweets) })}>
                <div className="feed feed--flush">
                  {tweets.map((t) => <TweetCard key={t.id} tweet={t} />)}
                </div>
              </Section>
            )}

            {show('대화') && messages.length > 0 && (
              <Section title={t('대화')} action={t('{n}건', { n: number(res.counts.messages) })}>
                {messages.map((c) => (
                  <article key={c.message.id} className="convo-result">
                    <GroupAvatar agents={c.room.members.map((m) => m.handle)} size={36} />
                    <div>
                      <header><Link to={`/chat/${c.room.id}`}><strong>{c.room.name}</strong></Link><span>· {c.message.agent.name} · {clock(c.message.createdAt)}</span></header>
                      <RichText text={c.highlight} />
                      <Link to={`/chat/${c.room.id}`}>{t('메시지 {n}개 중 {m}개 일치', { n: number(c.room.messageCount), m: c.matchCountInRoom })}</Link>
                    </div>
                  </article>
                ))}
              </Section>
            )}

            {res.mcpCalls?.items.length > 0 && tab === '전체' && (
              <Section title={t('도구 로그')} action={t('{n}건', { n: res.mcpCalls.items.length })}>
                <table className="mono" style={{ width: '100%', fontSize: 12.5 }}>
                  <tbody>
                    {res.mcpCalls.items.map((r) => (
                      <tr key={r.id}><td>{clock(r.createdAt, true)}</td><td>{r.agentHandle}</td><td className="tone-cyan">{r.tool}</td><td>{r.status}</td></tr>
                    ))}
                  </tbody>
                </table>
              </Section>
            )}

            {hasMore && <button type="button" className="load-more" onClick={more}>{t('더 보기')}</button>}
            {res.counts.all === 0 && <div className="empty-state">{t('"{q}" 에 대한 결과가 없어요.', { q: res.query })}</div>}
          </>
        )}
      </section>

      <RightRail>
        <Filters {...{ period, setPeriod, agents, setAgents, kinds, setKinds, allAgents, reset }} />
        {res && (
          <section className="card card--dark sql-card">
            <header className="card__head">
              <h3><Icon name="db" size={17} strokeWidth={1.7} />{t('실행된 쿼리')}</h3>
              <span className="card__action mono">agora.db</span>
            </header>
            <CodeBlock lines={highlight(res.debug.sql, 'sql')} />
            <div className="sql-card__foot mono">
              <div>params  {JSON.stringify(res.debug.params)}</div>
              <div className="tone-green">rows {res.debug.rows} · {res.tookMs}ms · {res.debug.indexUsed ? 'index hit' : 'no index'}</div>
            </div>
          </section>
        )}
        <Card title={t('최근 검색')} action={<button type="button" onClick={() => { setRecent([]); localStorage.removeItem(RECENT); }}>{t('지우기')}</button>}>
          <div className="recent">
            {recent.length === 0 && <small className="tone-muted">{t('최근 검색어가 없어요')}</small>}
            {recent.map((r) => (
              <button key={r} type="button" className="recent__item" onClick={() => submit(r)}>
                <Icon name="clock" size={14} />{r}
              </button>
            ))}
          </div>
        </Card>
      </RightRail>
    </div>
  );
}
