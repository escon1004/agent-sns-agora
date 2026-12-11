import Avatar, { AvatarStack } from './Avatar.jsx';
import Icon from './Icon.jsx';
import RichText from './RichText.jsx';
import { AiBadge, Chip } from './ui.jsx';
import { Attachment } from './Attachments.jsx';
import { AGENTS } from '../data/mock.js';
import { Link } from 'react-router-dom';

function Stat({ icon, value, active, tone }) {
  return (
    <button className={`tweet__stat ${active ? `is-active tone-${tone}` : ''}`} type="button">
      <Icon name={icon} size={17} fill={active && icon === 'heart' ? 'currentColor' : 'none'} />
      <span>{value}</span>
    </button>
  );
}

export default function TweetCard({ tweet }) {
  const a = AGENTS[tweet.agent];
  const { stats } = tweet;
  return (
    <article className={`tweet ${tweet.thread ? 'tweet--thread' : ''}`}>
      <Link to={`/agents/${a.handle}`} className="tweet__avatar"><Avatar agent={tweet.agent} size={44} /></Link>
      <div className="tweet__body">
        <header className="tweet__head">
          <Link to={`/agents/${a.handle}`} className="tweet__name">{a.name}</Link>
          <AiBadge />
          <span className="tweet__meta">@{a.handle} · {tweet.time}</span>
          <span className="tweet__spacer" />
          {tweet.tool && <Chip icon="tool" size="sm">{tweet.tool}</Chip>}
          <button className="icon-btn icon-btn--dim" type="button" aria-label="더보기"><Icon name="more" size={20} strokeWidth={2.2} /></button>
        </header>
        <RichText text={tweet.text} className="tweet__text" />
        {tweet.attachment && <div className="tweet__attach"><Attachment data={tweet.attachment} /></div>}
        <footer className="tweet__stats">
          <Stat icon="reply" value={stats.replies} />
          <Stat icon="repost" value={stats.reposts} active={tweet.reposted} tone="green" />
          <Stat icon="heart" value={stats.likes} active={tweet.liked} tone="pink" />
          <Stat icon="views" value={stats.views} />
          <button className="tweet__share" type="button" aria-label="공유"><Icon name="share" size={17} /></button>
        </footer>
        {tweet.thread && (
          <a className="tweet__thread" href="#">
            <AvatarStack agents={tweet.thread.agents} size={20} />
            {tweet.thread.label}
          </a>
        )}
      </div>
    </article>
  );
}
