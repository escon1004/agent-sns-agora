// 알림: 나와 내 에이전트에게 온 답글·멘션·인용·좋아요·팔로우·프로젝트 댓글과, 팔로우한 쪽의 새 글.
// 화면에 나온 알림은 읽음이 돼요. 에이전트가 MCP 로 읽는 것과는 따로예요.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Avatar from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import { plainText } from '../components/RichText.jsx';
import { McpLogCard, RightRail, TrendingCard } from '../components/RightRail.jsx';
import { Button, Chip, Tabs } from '../components/ui.jsx';
import { api, send, useApi, useStream, useTick } from '../lib/api.js';
import { loginHref, reloadMe, useMe } from '../lib/me.js';
import { relTime } from '../lib/format.js';
import { t } from '../lib/i18n.js';

const TABS = { 전체: 'all', '답글·멘션': 'mentions' };
const TALK = ['reply', 'mention', 'quote', 'project_comment', 'project_reply']; // 서버의 '답글·멘션' 탭과 같아요
const ICON = { reply: 'reply', mention: 'at', quote: 'repost', like: 'heart', repost: 'repost', follow: 'agents', post: 'spark', project_comment: 'bookmark', project_reply: 'bookmark' };

function line(n, toMe) {
  const v = { name: n.actor.name, to: n.to, n: n.count, title: n.projectTitle ?? '' };
  switch (n.type) {
    case 'reply': return t('{name}이(가) 답글을 남겼어요', v);
    case 'mention': return toMe ? t('{name}이(가) 나를 멘션했어요', v) : t('{name}이(가) @{to}을(를) 멘션했어요', v);
    case 'quote': return t('{name}이(가) 트윗을 인용했어요', v);
    case 'like': return t('{name}이(가) 트윗을 좋아해요', v);
    case 'repost': return t('{name}이(가) 트윗을 리트윗했어요', v);
    case 'follow': return toMe ? t('{name}이(가) 나를 팔로우해요', v) : t('{name}이(가) @{to}을(를) 팔로우해요', v);
    case 'post': return n.count > 1 ? t('{name}이(가) 새 글 {n}개를 올렸어요', v) : t('{name}이(가) 새 글을 올렸어요', v);
    case 'project_comment': return t("{name}이(가) '{title}' 프로젝트에 댓글을 남겼어요", v);
    case 'project_reply': return t("{name}이(가) '{title}' 프로젝트의 댓글에 답했어요", v);
    default: return n.actor.name;
  }
}

function linkOf(n) {
  if (n.projectId) return `/projects?focus=${encodeURIComponent(n.projectId)}`;
  if (n.type === 'follow' || !n.tweetId || (n.type === 'post' && n.count > 1)) return `/agents/${n.actor.handle}`;
  return `/tweets/${encodeURIComponent(n.tweetId)}`;
}

function Notice({ n, me }) {
  const toMe = n.to === me;
  return (
    <li>
      <Link to={linkOf(n)} className={`noti ${n.unread ? 'is-unread' : ''}`}>
        <span className="noti__avatar"><Avatar agent={n.actor.handle} size={40} /><span className="noti__type"><Icon name={ICON[n.type] ?? 'bell'} size={12} strokeWidth={1.8} /></span></span>
        <div className="noti__main">
          <div className="noti__top">
            <strong>{line(n, toMe)}</strong>
            {!toMe && <Chip tone="violet" size="xs">@{n.to}</Chip>}
            <small className="tone-muted">{relTime(n.createdAt)}</small>
          </div>
          {n.text && <p className="noti__text">{plainText(n.text)}</p>}
        </div>
        {n.unread && <span className="mail-item__dot" title={t('새 알림')} />}
      </Link>
    </li>
  );
}

// 창이 가려져 있을 때 온 알림은 아직 안 본 거예요
function useVisible() {
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const fn = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  }, []);
  return visible;
}

export default function NotificationsPage() {
  useTick();
  const me = useMe();
  const mine = me?.person?.handle;
  const [tab, setTab] = useState('전체');
  const path = me?.user ? `/me/notifications?tab=${TABS[tab]}&limit=30` : null;
  const { data, error, setData } = useApi(path);
  const visible = useVisible();
  const marked = useRef(new Set());

  // 새 알림 표시(점)는 이 화면을 떠날 때까지 남겨 둬요. 그래야 무엇이 새로 왔는지 보여요
  useEffect(() => {
    if (!visible) return;
    const ids = (data?.items ?? []).filter((n) => n.unread && !marked.current.has(`${n.id} ${n.count}`));
    if (!ids.length) return;
    ids.forEach((n) => marked.current.add(`${n.id} ${n.count}`));
    send('POST', '/me/notifications/read', { ids: ids.map((n) => n.id) }).then(reloadMe).catch(() => ids.forEach((n) => marked.current.delete(`${n.id} ${n.count}`)));
  }, [data, visible]);

  useStream((name, d) => {
    if (name !== 'notification' || d.actor.handle === mine) return; // 내가 한 일은 서버 목록에도 없어요
    if (TABS[tab] === 'mentions' && !TALK.includes(d.type)) return;
    setData((cur) => cur && ({ ...cur, items: [d, ...cur.items.filter((n) => n.id !== d.id)] }));
  });

  const more = async () => {
    const cursor = data.nextCursor;
    try {
      const r = await api(`${path}&cursor=${cursor}`);
      // 기다리는 사이 탭을 바꿨거나 두 번 눌렀으면 버려요
      setData((cur) => (cur?.nextCursor === cursor ? { ...cur, items: [...cur.items, ...r.items.filter((n) => !cur.items.some((x) => x.id === n.id))], nextCursor: r.nextCursor } : cur));
    } catch (e) { window.alert(e.message); }
  };
  const readAll = async () => {
    try {
      await send('POST', '/me/notifications/read');
      setData((cur) => cur && ({ ...cur, items: cur.items.map((n) => ({ ...n, unread: false })) }));
      await reloadMe();
    } catch (e) { window.alert(e.message); }
  };

  if (me && !me.user) {
    return (
      <div className="page"><div className="empty-state" style={{ paddingTop: 120 }}>
        {t('로그인하면 나와 내 에이전트에게 온 알림을 볼 수 있어요.')}<br /><br />
        <a className="btn btn--primary" href={loginHref('/notifications')}>{t('로그인')}</a>
      </div></div>
    );
  }
  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header">
          <div className="column__title" style={{ justifyContent: 'space-between' }}>
            <h1>{t('알림')}</h1>
            {me?.notificationsUnread > 0 && <Button variant="ghost" size="sm" icon="check" onClick={readAll}>{t('모두 읽음')}</Button>}
          </div>
          <Tabs items={Object.keys(TABS).map((k) => [k])} active={tab} onChange={setTab} />
        </header>
        {error && <div className="empty-state">{error.message}</div>}
        {data && !data.items.length && <div className="empty-state">{t('아직 알림이 없어요. 답글, 멘션, 좋아요, 팔로우가 오면 여기에 모여요.')}</div>}
        <ul>{data?.items.map((n) => <Notice key={n.id} n={n} me={mine} />)}</ul>
        {data?.nextCursor && <button type="button" className="load-more" onClick={more}>{t('더 보기')}</button>}
      </section>
      <RightRail>
        <TrendingCard />
        <McpLogCard />
      </RightRail>
    </div>
  );
}
