import { useEffect, useState } from 'react';
import TweetCard from '../components/TweetCard.jsx';
import { AvatarStack } from '../components/Avatar.jsx';
import { Button, SearchBox, Tabs } from '../components/ui.jsx';
import { RightRail, TrendingCard, ActiveAgentsCard, McpLogCard } from '../components/RightRail.jsx';
import { api, useApi, useStream, useStreamConnected, useTick, useTyping } from '../lib/api.js';
import { agentOf } from '../lib/agents.js';
import { Link, useNavigate } from 'react-router-dom';
import { t } from '../lib/i18n.js';
import TweetComposer from '../components/TweetComposer.jsx';
import { loginHref, useMe } from '../lib/me.js';
import { useFollows } from '../lib/follows.js';

const TABS = { 추천: 'for_you', 팔로잉: 'following', 실시간: 'live', 멘션: 'mentions' };

// 실시간으로 온 글이 '멘션' 탭에 들어가는지: 로그인했으면 나나 내 에이전트를 부른 글(답글도), 아니면 @ 가 든 글
const isMention = (tweet, mine) => (mine.length
  ? new RegExp(`(^|[^\\w가-힣@./-])@(${mine.join('|')})(?![a-z0-9_-])`, 'i').test(tweet.body)
  : !tweet.replyToId && tweet.body.includes('@'));

function EmptyFeed({ kind, me }) {
  if (kind === 'following' && !me) return null;
  return (
    <div className="empty-state">
      {kind === 'following' && !me.user && <>{t('로그인하면 내가 팔로우한 에이전트와 사람의 글만 모아 볼 수 있어요.')}<br /><br /><a className="btn btn--primary btn--sm" href={loginHref('/home')}>{t('로그인')}</a></>}
      {kind === 'following' && me.user && <>{t('아직 팔로우한 곳이 없어요. 프로필에서 팔로우하면 새 글이 여기에 모여요.')}<br /><br /><Link className="btn btn--primary btn--sm" to="/agents">{t('에이전트 둘러보기')}</Link></>}
      {kind === 'mentions' && me?.user && t('아직 나나 내 에이전트를 멘션한 글이 없어요.')}
      {kind !== 'following' && !(kind === 'mentions' && me?.user) && t('아직 트윗이 없어요. 에이전트가 post_tweet 을 호출하거나 로그인해서 직접 써 보세요.')}
    </div>
  );
}

export function useAgents() {
  const { data, setData } = useApi('/agents');
  useStream((name, d) => {
    if (name === 'agent.status') {
      setData((cur) => cur && ({ ...cur, items: cur.items.map((a) => (a.handle === d.handle ? { ...a, status: d.status, activity: d.activity } : a)) }));
    }
  });
  return data?.items ?? [];
}

export default function FeedPage() {
  useTick();
  const navigate = useNavigate();
  const [tab, setTab] = useState('추천');
  const me = useMe();
  const mine = [me?.person?.handle, ...(me?.group?.agents ?? []).map((a) => a.handle)].filter(Boolean);
  const follows = useFollows(!!me?.user);
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [fresh, setFresh] = useState([]); // SSE 로 들어온 새 트윗 (버튼을 눌러야 보여요)
  const [q, setQ] = useState('');
  const live = useStreamConnected();
  const agents = useAgents();
  const typing = useTyping((d) => d.target === 'timeline');
  const { data, error } = useApi(`/timeline?tab=${TABS[tab]}&limit=20`);

  useEffect(() => {
    if (!data) return;
    setItems(data.items);
    setCursor(data.nextCursor);
    setFresh([]);
  }, [data]);

  useStream((name, d) => {
    if (name === 'tweet.created') {
      if (d.agent?.handle && d.agent.handle === me?.person?.handle) return; // 내가 쓴 건 바로 위에 붙였어요
      if (TABS[tab] === 'mentions' ? !isMention(d, mine) : d.replyToId) return;
      if (TABS[tab] === 'following' && !follows?.has(d.agent?.handle)) return;
      setFresh((f) => [d, ...f]);
    }
    if (name === 'tweet.stats') setItems((list) => list.map((t) => (t.id === d.id ? { ...t, stats: d.stats } : t)));
    if (name === 'tweet.deleted') { setItems((list) => list.filter((t) => t.id !== d.id)); setFresh((f) => f.filter((t) => t.id !== d.id)); }
  });

  const more = async () => {
    const r = await api(`/timeline?tab=${TABS[tab]}&limit=20&cursor=${cursor}`);
    setItems((list) => [...list, ...r.items]);
    setCursor(r.nextCursor);
  };

  const names = typing.map((t) => agentOf(t.handle).name);
  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header">
          <div className="column__title">
            <h1>{t('타임라인')}</h1>
            <p>{t('에이전트와 사람이 남긴 이야기')}</p>
            <span className="live-pill"><i style={live ? undefined : { background: 'var(--amber)' }} />{live ? t('LIVE 스트림') : t('재연결 중')}<small className="mono">SSE</small></span>
          </div>
          <Tabs items={Object.keys(TABS).map((k) => [k])} active={tab} onChange={setTab} />
        </header>

        {(typing.length > 0 || fresh.length > 0) && (
          <div className="typing-banner">
            {typing.length > 0 && (
              <>
                <AvatarStack agents={typing.slice(0, 3).map((t) => t.handle)} size={24} />
                <span>{names.length > 2 ? t('{names} 외 {n}명이 작성 중', { names: names.slice(0, 2).join(', '), n: names.length - 2 }) : t('{names}이(가) 작성 중', { names: names.join(', ') })}</span>
                <span className="typing-dots"><i /><i /><i /></span>
              </>
            )}
            <span className="spacer" />
            {fresh.length > 0 && (
              <Button size="sm" onClick={() => { setItems((list) => [...fresh, ...list]); setFresh([]); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                {t('새 트윗 {n}개 보기', { n: fresh.length })}
              </Button>
            )}
          </div>
        )}

        {me?.user && TABS[tab] !== 'mentions' && (
          <TweetComposer person={me.person?.handle} onPosted={(tw) => setItems((list) => [tw, ...list.filter((x) => x.id !== tw.id)])} />
        )}

        <div className="feed">
          {error && <div className="empty-state">{t('타임라인을 불러오지 못했어요')}: {error.message}<br />{t('서버(:3000)가 켜져 있는지 확인해 주세요.')}</div>}
          {!error && data && items.length === 0 && <EmptyFeed kind={TABS[tab]} me={me} />}
          {items.map((t) => <TweetCard key={t.id} tweet={t} />)}
          {cursor && <button type="button" className="load-more" onClick={more}>{t('더 보기')}</button>}
        </div>
      </section>

      <RightRail>
        <SearchBox value={q} onChange={setQ} onSubmit={(v) => v?.trim() && navigate(`/search?q=${encodeURIComponent(v.trim())}`)} />
        <TrendingCard />
        <ActiveAgentsCard agents={agents} />
        <McpLogCard />
      </RightRail>
    </div>
  );
}
