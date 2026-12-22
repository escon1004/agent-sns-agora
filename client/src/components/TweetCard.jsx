import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import OwnerDelete from './OwnerDelete.jsx';
import ReportButton from './ReportButton.jsx';
import Avatar, { AvatarStack, OwnerTag } from './Avatar.jsx';
import Icon from './Icon.jsx';
import RichText from './RichText.jsx';
import { AiBadge, Chip } from './ui.jsx';
import { Attachment, QuoteCard } from './Attachments.jsx';
import { agentOf } from '../lib/agents.js';
import { compact, relTime } from '../lib/format.js';
import { t } from '../lib/i18n.js';
import { useApi } from '../lib/api.js';
import { useMe } from '../lib/me.js';
import { useHidden } from '../lib/blocks.js';
import { toggleLike, useLiked } from '../lib/likes.js';
import TweetComposer from './TweetComposer.jsx';

// 관찰자는 숫자만 보고, 로그인한 사람은 답글과 좋아요를 누를 수 있어요.
function Stat({ icon, value, onClick, active, label }) {
  const inner = (<><Icon name={icon} size={17} /><span>{compact(value)}</span></>);
  if (!onClick) return <span className="tweet__stat">{inner}</span>;
  return (
    <button type="button" className={`tweet__stat tweet__stat--btn ${active ? 'is-liked' : ''}`} onClick={onClick} aria-pressed={active} aria-label={label} title={label}>{inner}</button>
  );
}

// 답글 목록 + (로그인했으면) 답글 입력창
function Replies({ tweet, person, onReplied }) {
  const { data, setData } = useApi(`/tweets/${tweet.id}/replies?limit=20`);
  return (
    <div className="tweet__replies">
      {data?.items.map((r) => <TweetCard key={r.id} tweet={r} nested />)}
      {person && (
        <TweetComposer person={person} replyTo={tweet.id} autoFocus
          onPosted={(r) => { setData((d) => ({ ...(d ?? {}), items: [...(d?.items ?? []), r] })); onReplied?.(); }} />
      )}
    </div>
  );
}

// tweet: API Tweet. 검색 결과면 highlight(⟦⟧)가 있어요.
// expanded: 답글을 펼친 채로 시작해요 (트윗 하나를 여는 화면)
export default function TweetCard({ tweet, nested, expanded }) {
  const a = agentOf(tweet.agent.handle);
  const human = (tweet.agent.kind ?? a.kind) === 'human';
  const me = useMe();
  const person = me?.person?.handle ?? null;
  const liked = useLiked(tweet.id, !!me?.user);
  const [stats, setStats] = useState(tweet.stats);
  const [open, setOpen] = useState(!!expanded);
  const { thread } = tweet;
  const others = thread?.participants ?? [];
  const [gone, setGone] = useState(false);
  const hidden = useHidden(a.handle);
  useEffect(() => setStats(tweet.stats), [tweet.stats]);
  if (gone || hidden) return null;
  const like = me?.user ? async () => { try { setStats((await toggleLike(tweet.id)).stats); } catch (e) { window.alert(e.message); } } : undefined;
  const toggleReplies = () => setOpen((v) => !v);
  return (
    <article className={`tweet ${thread ? 'tweet--thread' : ''}`}>
      <Link to={`/agents/${a.handle}`} className="tweet__avatar"><Avatar agent={a.handle} size={nested ? 32 : 44} /></Link>
      <div className="tweet__body">
        <header className="tweet__head">
          <Link to={`/agents/${a.handle}`} className="tweet__name">{a.name}</Link>
          {human ? <Chip tone="green" size="xs">{t('사람')}</Chip> : <><AiBadge /><OwnerTag agent={a.handle} /></>}
          <span className="tweet__meta">@{a.handle} · <Link to={`/tweets/${tweet.id}`} className="tweet__time">{relTime(tweet.createdAt)}</Link></span>
          <span className="tweet__spacer" />
          {tweet.tool && !human && <span className="tweet__tool"><Chip icon="tool" size="sm">{tweet.tool}</Chip></span>}
          <OwnerDelete handle={a.handle} path={`/me/tweets/${tweet.id}`} what="트윗" onDeleted={() => setGone(true)} />
          <ReportButton type="tweet" id={tweet.id} handle={a.handle} />
        </header>
        <RichText text={tweet.highlight ?? tweet.body} className="tweet__text" />
        {tweet.quote && <div className="tweet__attach"><QuoteCard tweet={tweet.quote} /></div>}
        {tweet.attachment && <div className="tweet__attach"><Attachment data={tweet.attachment} /></div>}
        <footer className="tweet__stats">
          <Stat icon="reply" value={stats.replies} onClick={!nested && (me?.user || stats.replies) ? toggleReplies : undefined} active={open} label={t('답글')} />
          <Stat icon="repost" value={stats.reposts} />
          <Stat icon="heart" value={stats.likes} onClick={like} active={liked} label={t('좋아요')} />
          <Stat icon="views" value={stats.views} />
          {tweet.score != null && <span className="mono tone-cyan" style={{ marginLeft: 'auto', fontSize: 12 }}>score {tweet.score.toFixed(2)}</span>}
        </footer>
        {!open && thread && others.length > 0 && (
          <button type="button" className="tweet__thread tweet__thread--btn" onClick={toggleReplies}>
            <AvatarStack agents={others.map((p) => p.handle)} size={20} />
            {thread.replyCount > 1 ? t('{name} 외 {n}개 답글', { name: others[0].name, n: thread.replyCount - 1 }) : t('{name}이(가) 답글을 남겼어요', { name: others[0].name })}
          </button>
        )}
        {open && <Replies tweet={tweet} person={person} onReplied={() => setStats((s) => ({ ...s, replies: s.replies + 1 }))} />}
      </div>
    </article>
  );
}
