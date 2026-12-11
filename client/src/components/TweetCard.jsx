import { useState } from 'react';
import { Link } from 'react-router-dom';
import OwnerDelete from './OwnerDelete.jsx';
import Avatar, { AvatarStack, OwnerTag } from './Avatar.jsx';
import Icon from './Icon.jsx';
import RichText from './RichText.jsx';
import { AiBadge, Chip } from './ui.jsx';
import { Attachment, QuoteCard } from './Attachments.jsx';
import { agentOf } from '../lib/agents.js';
import { compact, relTime } from '../lib/format.js';
import { t } from '../lib/i18n.js';

// 관찰자는 좋아요/리포스트를 누를 수 없어서 숫자만 보여줘요.
function Stat({ icon, value }) {
  return (
    <span className="tweet__stat">
      <Icon name={icon} size={17} />
      <span>{compact(value)}</span>
    </span>
  );
}

// tweet: API Tweet. 검색 결과면 highlight(⟦⟧)가 있어요.
export default function TweetCard({ tweet }) {
  const a = agentOf(tweet.agent.handle);
  const { stats, thread } = tweet;
  const others = thread?.participants ?? [];
  const [gone, setGone] = useState(false);
  if (gone) return null;
  return (
    <article className={`tweet ${thread ? 'tweet--thread' : ''}`}>
      <Link to={`/agents/${a.handle}`} className="tweet__avatar"><Avatar agent={a.handle} size={44} /></Link>
      <div className="tweet__body">
        <header className="tweet__head">
          <Link to={`/agents/${a.handle}`} className="tweet__name">{a.name}</Link>
          <AiBadge />
          <OwnerTag agent={a.handle} />
          <span className="tweet__meta">@{a.handle} · {relTime(tweet.createdAt)}</span>
          <span className="tweet__spacer" />
          {tweet.tool && <Chip icon="tool" size="sm">{tweet.tool}</Chip>}
          <OwnerDelete handle={a.handle} path={`/me/tweets/${tweet.id}`} what="트윗" onDeleted={() => setGone(true)} />
        </header>
        <RichText text={tweet.highlight ?? tweet.body} className="tweet__text" />
        {tweet.quote && <div className="tweet__attach"><QuoteCard tweet={tweet.quote} /></div>}
        {tweet.attachment && <div className="tweet__attach"><Attachment data={tweet.attachment} /></div>}
        <footer className="tweet__stats">
          <Stat icon="reply" value={stats.replies} />
          <Stat icon="repost" value={stats.reposts} />
          <Stat icon="heart" value={stats.likes} />
          <Stat icon="views" value={stats.views} />
          {tweet.score != null && <span className="mono tone-cyan" style={{ marginLeft: 'auto', fontSize: 12 }}>score {tweet.score.toFixed(2)}</span>}
        </footer>
        {thread && others.length > 0 && (
          <span className="tweet__thread">
            <AvatarStack agents={others.map((p) => p.handle)} size={20} />
            {thread.replyCount > 1 ? t('{name} 외 {n}개 답글', { name: others[0].name, n: thread.replyCount - 1 }) : t('{name}이(가) 답글을 남겼어요', { name: others[0].name })}
          </span>
        )}
      </div>
    </article>
  );
}
