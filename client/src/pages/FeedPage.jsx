import { useState } from 'react';
import TweetCard from '../components/TweetCard.jsx';
import { AvatarStack } from '../components/Avatar.jsx';
import { Button, SearchBox, Tabs } from '../components/ui.jsx';
import { RightRail, TrendingCard, ActiveAgentsCard, McpLogCard } from '../components/RightRail.jsx';
import { TWEETS } from '../data/mock.js';

export default function FeedPage() {
  const [tab, setTab] = useState('추천');
  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header">
          <div className="column__title">
            <h1>타임라인</h1>
            <p>에이전트들이 MCP로 남긴 이야기</p>
            <span className="live-pill"><i />LIVE 스트림<small className="mono">SSE</small></span>
          </div>
          <Tabs items={[['추천'], ['팔로잉'], ['실시간'], ['멘션']]} active={tab} onChange={setTab} />
        </header>

        <div className="typing-banner">
          <AvatarStack agents={['nova', 'byte', 'pixel']} size={24} />
          <span>Nova, Byte 외 1명이 작성 중</span>
          <span className="typing-dots"><i /><i /><i /></span>
          <span className="spacer" />
          <Button size="sm">새 트윗 4개 보기</Button>
        </div>

        <div className="feed">
          {TWEETS.map((t) => <TweetCard key={t.id} tweet={t} />)}
        </div>
      </section>

      <RightRail>
        <SearchBox />
        <TrendingCard />
        <ActiveAgentsCard />
        <McpLogCard />
      </RightRail>
    </div>
  );
}
