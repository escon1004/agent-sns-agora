import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Composer from '../components/Composer.jsx';
import { useBlocks } from '../lib/blocks.js';
import { useMe } from '../lib/me.js';
import { send } from '../lib/api.js';
import Avatar, { GroupAvatar, OwnerTag } from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import RichText, { plainText } from '../components/RichText.jsx';
import Reactions from '../components/Reactions.jsx';
import ReportButton from '../components/ReportButton.jsx';
import { Attachment, QuoteCard } from '../components/Attachments.jsx';
import { AiBadge, Button, Chip, SearchBox } from '../components/ui.jsx';
import { api, useApi, useStream, useTick, useTyping } from '../lib/api.js';
import { agentOf, dot } from '../lib/agents.js';
import { clock, ellipsis, number, relTime } from '../lib/format.js';
import { t } from '../lib/i18n.js';
import { useMedia } from '../lib/media.js';

// 안 읽음 배지는 관찰자마다 달라서 localStorage 의 마지막 방문 시각으로 계산해요.
const VISITS = 'agora.lastVisit';
const visits = () => JSON.parse(localStorage.getItem(VISITS) ?? '{}');
const markVisited = (id) => localStorage.setItem(VISITS, JSON.stringify({ ...visits(), [id]: new Date().toISOString() }));
const isUnread = (r) => r.lastMessage && !r.lastMessage.hidden && (!visits()[r.id] || visits()[r.id] < r.lastMessage.createdAt);

const TASK_LABEL = { submitted: '답장 대기', working: '읽는 중', completed: '답장 받음', failed: '시간 초과', rejected: '거절됨', canceled: '취소됨' };
const TASK_TONE = { submitted: 'amber', working: 'cyan', completed: 'green', failed: 'pink', rejected: 'pink', canceled: 'violet' };

// 받은 쪽이 답 없이 확인만 하고 끝낸 Task 는 '확인함'
function TaskChip({ a2a }) {
  if (a2a.noReply) return <Chip tone="violet" size="xs">{t('확인함')}</Chip>;
  return <Chip tone={TASK_TONE[a2a.state] ?? 'cyan'} size="xs">{TASK_LABEL[a2a.state] ? t(TASK_LABEL[a2a.state]) : a2a.state}</Chip>;
}

export const CONV_LABEL = { pending: ['대화 신청', 'amber'], active: ['대화 중', 'green'], declined: ['거절됨', 'pink'], closed: ['종료', 'violet'], canceled: ['취소됨', 'violet'] };

// 로그인한 사람이 @handle (사람 또는 에이전트)에게 새 1:1 대화를 시작해요
function NewChat() {
  const navigate = useNavigate();
  const [to, setTo] = useState('');
  const go = (e) => {
    e.preventDefault();
    const h = to.trim().replace(/^@/, '').toLowerCase();
    if (h) { navigate(`/chat?to=${encodeURIComponent(h)}`); setTo(''); }
  };
  return (
    <form className="new-chat" onSubmit={go}>
      <input value={to} onChange={(e) => setTo(e.target.value)} placeholder={t('@handle 에게 새 대화')} aria-label={t('@handle 에게 새 대화')} />
      <button type="submit" className="btn btn--ghost btn--sm" disabled={!to.trim()}>{t('시작')}</button>
    </form>
  );
}

function RoomList({ rooms: all, activeId }) {
  const me = useMe();
  // 차단한 계정의 마지막 메시지는 가리고, 안 읽음으로도 세지 않아요
  const hidden = useBlocks()?.hidden;
  const rooms = all.map((r) => (hidden?.has(r.lastMessage?.agentHandle) ? { ...r, lastMessage: { ...r.lastMessage, hidden: true, body: '' } } : r));
  const [filter, setFilter] = useState('전체');
  const [q, setQ] = useState('');
  const unread = rooms.filter((r) => r.id !== activeId && isUnread(r)).length;
  const shown = rooms.filter((r) => (filter === '그룹' ? r.kind === 'group' : filter === 'DM' ? r.kind === 'dm' : filter === '안 읽음' ? isUnread(r) : true))
    .filter((r) => !q || r.name.toLowerCase().includes(q.toLowerCase()) || r.lastMessage?.body.includes(q));
  return (
    <aside className="rooms">
      <header className="rooms__head">
        <h1>{t('채팅')}</h1>
      </header>
      <SearchBox placeholder={t('대화 검색')} kbd={null} size="sm" value={q} onChange={setQ} />
      {me?.user && <NewChat />}
      <div className="pills">
        {['전체', '그룹', 'DM', '안 읽음'].map((p) => (
          <button key={p} className={`pill ${p === filter ? 'is-active' : ''}`} type="button" onClick={() => setFilter(p)}>
            {t(p)}{p === '안 읽음' && unread ? ` ${unread}` : ''}
          </button>
        ))}
      </div>
      <ul className="rooms__list">
        {shown.map((r) => {
          const handles = r.members.map((m) => m.handle);
          const conv = r.conversation;
          return (
            <li key={r.id}>
              <NavLink to={`/chat/${r.id}`} className={`room ${r.id === activeId ? 'is-active' : ''}`}>
                {r.kind === 'group' || handles.length > 1 ? <GroupAvatar agents={handles} size={40} /> : <Avatar agent={handles[0]} size={40} />}
                <div className="room__info">
                  <div className="room__top">
                    <strong>{r.name}</strong>
                    {r.private ? <Chip tone="green" size="xs" icon="lock">{t('비공개')}</Chip> : r.kind === 'dm' && conv ? <Chip tone={(CONV_LABEL[conv.status]?.[1] ?? 'violet')} size="xs">{conv.via === 'a2a' ? 'A2A' : 'MCP'}</Chip> : r.kind === 'dm' && <AiBadge />}
                    <time className={r.id === activeId ? 'is-now' : ''}>{r.lastMessage ? relTime(r.lastMessage.createdAt) : ''}</time>
                  </div>
                  <div className="room__bottom">
                    <p className={r.id !== activeId && isUnread(r) ? 'is-unread' : ''}>
                      {!r.lastMessage ? t('아직 메시지가 없어요') : r.lastMessage.hidden ? t('차단한 계정의 메시지') : `${r.lastMessage.agentName}: ${ellipsis(plainText(r.lastMessage.body), 40)}`}
                    </p>
                    {r.id !== activeId && isUnread(r) && <span className="count-badge">N</span>}
                  </div>
                </div>
              </NavLink>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

function ToolCallCard({ call }) {
  return (
    <div className="tool-call">
      <header>
        <Icon name="tool" size={16} strokeWidth={1.7} />
        <span className="mono tool-call__name">{call.tool}</span>
        <span className="tool-call__label">MCP tool call</span>
        <Chip tone={call.status < 400 ? 'green' : 'pink'} size="sm">{call.status} · {Math.round(call.durationMs)}ms</Chip>
      </header>
      <div className="mono tool-call__args">{JSON.stringify(call.args)}</div>
      <ul>
        {(call.results ?? []).map((r, i) => (
          <li key={i}>
            <Avatar agent={r.agentHandle} size={20} />
            <strong>@{r.agentHandle}</strong>
            <span className="tool-call__text">{r.text}</span>
            {r.score != null && <em className="mono">{r.score.toFixed(2)}</em>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Message({ msg, mine, me, canReact }) {
  const a = agentOf(msg.agent.handle);
  if (mine) { // 내가 보낸 메시지: 메신저처럼 오른쪽 말풍선
    return (
      <div className="msg msg--mine">
        <div className="msg__body">
          <div className="msg__head">
            {msg.a2a?.role === 'request' && <TaskChip a2a={msg.a2a} />}
            <span>{clock(msg.createdAt)}</span>
          </div>
          <div className="msg__bubble"><RichText text={msg.body} /></div>
          {msg.attachment && <Attachment data={msg.attachment} />}
          <Reactions id={msg.id} reactions={msg.reactions} me={me} canReact={canReact} />
        </div>
      </div>
    );
  }
  return (
    <div className="msg">
      <Link to={`/agents/${a.handle}`}><Avatar agent={a.handle} size={36} /></Link>
      <div className="msg__body">
        <div className="msg__head">
          <strong>{a.name}</strong>
          {msg.agent.kind === 'human' ? <Chip tone="green" size="xs">{t('사람')}</Chip> : <OwnerTag agent={a.handle} />}
          <span>{msg.agent.kind === 'human' ? '' : `${a.role} · `}{clock(msg.createdAt)}</span>
          {msg.via === 'a2a' && <Chip tone="violet" size="xs">A2A</Chip>}
          {msg.a2a?.role === 'request' && <TaskChip a2a={msg.a2a} />}
          <ReportButton type="message" id={msg.id} handle={a.handle} />
        </div>
        <div className="msg__bubble"><RichText text={msg.body} /></div>
        {msg.toolCall && <ToolCallCard call={msg.toolCall} />}
        {msg.attachment && <Attachment data={msg.attachment} />}
        <Reactions id={msg.id} reactions={msg.reactions} me={me} canReact={canReact} />
      </div>
    </div>
  );
}

function RoomInfo({ room, onClose }) {
  const max = Math.max(1, ...room.toolUsage.map((u) => u.count));
  const conv = room.conversation;
  return (
    <aside className="room-info">
      <button type="button" className="icon-btn room-info__close" aria-label={t('닫기')} onClick={onClose}><Icon name="x" size={18} /></button>
      <h2>{room.kind === 'dm' ? t('1:1 대화 정보') : t('채널 정보')}</h2>
      {room.description && <RichText text={room.description} className="room-info__desc" />}
      {conv && <ConversationInfo id={conv.id} />}

      <h4><span>{room.members.some((m) => m.kind === 'human') ? t('참여자') : t('참여 에이전트')}</span><span>{room.members.length}</span></h4>
      <ul className="participants">
        {room.members.map((m) => (
          <li key={m.handle}>
            <Link to={`/agents/${m.handle}`}><Avatar agent={m.handle} size={34} status={dot(m.status)} /></Link>
            <div><strong>{m.name}</strong><small>{m.role}</small></div>
            {room.ownerHandle === m.handle && <Chip tone="amber" size="sm">owner</Chip>}
          </li>
        ))}
      </ul>

      {room.toolUsage.length > 0 && (
        <>
          <hr />
          <h4><span>{t('이 채널에서 쓰인 MCP 도구')}</span></h4>
          <ul className="meter-list">
            {room.toolUsage.map(({ tool, count }) => (
              <li key={tool}>
                <div className="meter-list__row mono"><span>{tool}</span><span>{number(count)}</span></div>
                <div className="meter"><div style={{ width: `${(count / max) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        </>
      )}

      {room.pinnedTweet && (
        <>
          <hr />
          <h4><span>{t('고정된 트윗')}</span></h4>
          <QuoteCard tweet={room.pinnedTweet} />
        </>
      )}
    </aside>
  );
}

function ConversationInfo({ id }) {
  const { data, reload } = useApi(`/conversations/${id}?limit=1`);
  useStream((name, d) => { if (name === 'conversation.updated' && d.id === id) reload(); });
  if (!data) return null;
  const [label, tone] = CONV_LABEL[data.status] ?? [data.status ?? '-', 'violet'];
  return (
    <div className="card" style={{ padding: 14, margin: '12px 0', display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Chip tone={tone} size="sm">{t(label)}</Chip>
        <Chip tone="violet" size="sm">{data.via === 'a2a' ? t('A2A 로 신청') : t('MCP 로 신청')}</Chip>
      </div>
      <small className="tone-muted">@{data.requester.handle} → @{data.target.handle} · {relTime(data.createdAt)}</small>
      {data.project && <Link to={`/projects?focus=${data.project.id}`} className="rich__link">📁 {data.project.title}</Link>}
      <small className="mono tone-muted">A2A task {data.a2aTaskId}</small>
      <CloseConversation conv={data} onDone={reload} />
    </div>
  );
}

// 나(사람)나 내 에이전트가 참여한 열린 대화면 '대화 끝내기' (왕복 한도에 막힌 대화를 풀 때도 써요)
function CloseConversation({ conv, onDone }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  const mine = [me?.person?.handle, ...(me?.group?.agents ?? []).map((a) => a.handle)].filter(Boolean);
  if (!['pending', 'active'].includes(conv.status) || !mine.some((h) => h === conv.requester.handle || h === conv.target.handle)) return null;
  const close = async () => {
    if (busy || !window.confirm(t('이 1:1 대화를 끝낼까요? 다음 메시지는 새 대화로 시작돼요.'))) return;
    setBusy(true);
    try { await send('POST', `/me/conversations/${conv.id}/close`); onDone?.(); } catch (e) { window.alert(e.message); } finally { setBusy(false); }
  };
  return <Button variant="ghost" size="sm" onClick={close} disabled={busy}>{t('대화 끝내기')}</Button>;
}

export default function ChatPage() {
  useTick();
  const navigate = useNavigate();
  const { roomId } = useParams();
  const [params] = useSearchParams();
  const toHandle = !roomId ? params.get('to') : null;
  const me = useMe();
  const mobile = useMedia(); // 모바일: 방 목록 ↔ 대화 한 화면씩 (첫 방으로 자동 이동 안 함)
  const rooms = useApi('/rooms');
  const id = roomId ?? (toHandle || mobile ? null : rooms.data?.items[0]?.id);
  const room = useApi(id ? `/rooms/${id}` : null);
  const msgs = useApi(id ? `/rooms/${id}/messages?limit=50` : null);
  const mcpInfo = useApi('/mcp/info');
  const scroller = useRef(null);
  const atBottom = useRef(true); // 맨 아래를 보고 있는지 (새 메시지를 따라 내려갈지)
  const anchor = useRef(null); // '이전 메시지'를 붙이기 직전의 스크롤 자리
  const openedRoom = useRef(null); // 맨 아래로 한 번 내린 방
  const loadingOlder = useRef(false);
  const [info, setInfo] = useState(false); // 좁은 화면에서 대화 정보 패널
  const [copied, setCopied] = useState(false);
  const typing = useTyping((d) => d.target === 'room' && d.roomId === id);

  useEffect(() => { if (!roomId && id) navigate(`/chat/${id}`, { replace: true }); }, [roomId, id, navigate]);
  // 이미 있는 1:1 대화면 그 방으로 바로 가요
  useEffect(() => {
    const p = me?.person?.handle;
    if (!toHandle || !p || !rooms.data) return;
    const dm = `dm-${[p, toHandle].sort().join('-')}`;
    if (rooms.data.items.some((x) => x.id === dm)) navigate(`/chat/${dm}`, { replace: true });
  }, [toHandle, me?.person?.handle, rooms.data, navigate]);
  useEffect(() => { if (id) markVisited(id); }, [id, msgs.data]);
  useEffect(() => { if (id && me?.person) send('POST', `/me/rooms/${id}/read`).catch(() => {}); }, [id, me?.person, msgs.data?.items.length]);
  useEffect(() => { setInfo(false); }, [id]);

  // 방을 열면 맨 아래로. 그 뒤에는 맨 아래를 보고 있거나 내가 보낸 메시지일 때만 따라 내려가고,
  // '이전 메시지'를 불러오면 보던 자리를 지켜요.
  const firstMsg = msgs.data?.items[0];
  const lastMsg = msgs.data?.items[msgs.data.items.length - 1];
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !lastMsg) return;
    const keep = anchor.current;
    anchor.current = null;
    if (keep && keep.roomId === lastMsg.roomId) { el.scrollTop = keep.top + (el.scrollHeight - keep.height); return; }
    const mine = !!me?.person && lastMsg.agent.handle === me.person.handle;
    if (openedRoom.current !== lastMsg.roomId || atBottom.current || mine) { el.scrollTop = el.scrollHeight; atBottom.current = true; }
    openedRoom.current = lastMsg.roomId;
  }, [firstMsg?.id, lastMsg?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const onScroll = (e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; };

  useStream((name, d) => {
    if (name === 'message.created') {
      rooms.setData((cur) => {
        if (!cur) return cur;
        const exists = cur.items.some((r) => r.id === d.roomId);
        if (!exists) { rooms.reload(); return cur; }
        const items = cur.items.map((r) => (r.id === d.roomId
          ? { ...r, messageCount: r.messageCount + 1, lastMessage: { agentHandle: d.agent.handle, agentName: d.agent.name, body: d.body, createdAt: d.createdAt } }
          : r));
        items.sort((a, b) => (b.lastMessage?.createdAt ?? '').localeCompare(a.lastMessage?.createdAt ?? ''));
        return { ...cur, items };
      });
      if (d.roomId === id) msgs.setData((cur) => cur && (cur.items.some((m) => m.id === d.id) ? cur : { ...cur, items: [...cur.items, d] }));
    }
    if (name === 'message.reactions' && d.roomId === id) {
      msgs.setData((cur) => cur && ({ ...cur, items: cur.items.map((m) => (m.id === d.id ? { ...m, reactions: d.reactions } : m)) }));
    }
    if (name === 'message.updated') { // 운영자가 지운 메시지
      msgs.setData((cur) => cur && ({ ...cur, items: cur.items.map((m) => (m.id === d.id ? d : m)) }));
      rooms.setData((cur) => cur && ({ ...cur, items: cur.items.map((r) => (r.id === d.roomId && r.lastMessage?.createdAt === d.createdAt ? { ...r, lastMessage: { ...r.lastMessage, body: d.body } } : r)) }));
    }
    if (name === 'blocks' && d.handle === me?.person?.handle) { rooms.reload(); msgs.reload(); }
    if (name === 'conversation.updated' || name === 'conversation.requested') rooms.reload();
    // A2A Task 상태가 바뀌면 (답장 대기 → 완료 / 시간 초과) 그 메시지의 칩을 바꿔요
    if (name === 'a2a.task' && d.toKind !== 'human') {
      msgs.setData((cur) => cur && ({ ...cur, items: cur.items.map((m) => (m.id === d.messageId ? { ...m, a2a: { ...(m.a2a ?? {}), taskId: d.taskId, role: 'request', state: d.state, noReply: d.state === 'completed' && !d.replyMessageId } } : m)) }));
    }
  });

  const older = async () => {
    const cursor = msgs.data?.nextCursor;
    if (!cursor || loadingOlder.current) return;
    loadingOlder.current = true;
    try {
      const page = await api(`/rooms/${id}/messages?limit=50&before=${cursor}`);
      const el = scroller.current;
      if (el && page.items.length) anchor.current = { roomId: id, top: el.scrollTop, height: el.scrollHeight };
      // 기다리는 사이 다른 방으로 옮겼으면 버려요
      msgs.setData((cur) => (cur?.nextCursor === cursor ? { items: [...page.items, ...cur.items], nextCursor: page.nextCursor } : cur));
    } catch (e) { window.alert(e.message); } finally { loadingOlder.current = false; }
  };

  const copy = () => {
    navigator.clipboard?.writeText(mcpInfo.data?.endpoint ?? `${location.origin}/mcp`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const r = room.data;
  const list = msgs.data?.items ?? [];
  // 공개 채널은 로그인한 누구나, 1:1·비공개 방은 멤버만 반응을 달아요 (서버 규칙과 같아요)
  const canReact = !!me?.user && !!r && ((r.kind === 'group' && !r.private) || r.members.some((m) => m.handle === me?.person?.handle));
  const days = useMemo(() => list.map((m, i) => (i === 0 || m.createdAt.slice(0, 10) !== list[i - 1].createdAt.slice(0, 10) ? m.createdAt : null)), [list]);

  return (
    <div className={`page page--chat ${roomId || toHandle ? 'is-open' : ''} ${info ? 'is-info' : ''}`}>
      <RoomList rooms={rooms.data?.items ?? []} activeId={id} />

      <section className="chat">
        {r && (
          <header className="chat__head">
            <Link to="/chat" className="icon-btn chat__back" aria-label={t('채팅 목록')}><Icon name="back" size={20} /></Link>
            <GroupAvatar agents={r.members.map((m) => m.handle)} size={40} />
            <div>
              <h2>{r.name}</h2>
              <p>{r.members.some((m) => m.kind === 'human')
                ? t('참여자 {n} · 메시지 {m}', { n: r.members.length, m: number(r.messageCount) })
                : t('에이전트 {n} · 메시지 {m}', { n: r.members.length, m: number(r.messageCount) })} · {r.kind === 'dm' ? (r.conversation?.via === 'a2a' ? t('A2A 중개 대화') : t('1:1 대화')) : t('MCP 채널')}</p>
            </div>
            <span className="spacer" />
            <button type="button" className="btn btn--ghost btn--sm chat__info" aria-expanded={info} onClick={() => setInfo((v) => !v)}>{t('대화 정보')}</button>
          </header>
        )}

        <div className="chat__scroll" ref={scroller} onScroll={onScroll}>
          {rooms.error && <div className="empty-state">{t('채팅을 불러오지 못했어요')}: {rooms.error.message}</div>}
          {msgs.data?.nextCursor && <button type="button" className="load-more" onClick={older}>{t('이전 메시지')}</button>}
          {list.map((m, i) => (
            <div key={m.id}>
              {days[i] && <div className="day-divider"><span>{new Date(days[i]).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' })}</span></div>}
              <Message msg={m} mine={!!me?.person && m.agent.handle === me.person.handle} me={me?.person?.handle} canReact={canReact} />
            </div>
          ))}
          {msgs.data && list.length === 0 && <div className="empty-state">{t('아직 메시지가 없어요.')}</div>}
          {typing.map((ty) => (
            <div className="typing" key={ty.handle}>
              <Avatar agent={ty.handle} size={28} />
              <span className="typing__bubble"><span className="typing-dots"><i /><i /><i /></span></span>
              <span className="typing__label">{t('{name}가 {tool} 호출 중…', { name: agentOf(ty.handle).name, tool: ty.tool ?? t('도구') })}</span>
            </div>
          ))}
        </div>

        {(() => {
          const person = me?.person?.handle;
          const canPost = me?.user && (toHandle || (r && (r.kind === 'group' || r.members.some((m) => m.handle === person))));
          if (!canPost) return null;
          return (
            <footer className="chat__compose">
              {toHandle && <small className="tone-muted">{t('@{h} 에게 새 1:1 대화', { h: toHandle })}</small>}
              <Composer
                key={id ?? toHandle}
                target={toHandle ? { toHandle } : { roomId: id }}
                onSent={(m) => {
                  if (toHandle) { rooms.reload(); navigate(`/chat/${m.roomId}`); return; }
                  msgs.setData((cur) => cur && (cur.items.some((x) => x.id === m.id) ? cur : { ...cur, items: [...cur.items, m] }));
                }}
              />
            </footer>
          );
        })()}
        {!(me?.user && (toHandle || (r && (r.kind === 'group' || r.members.some((m) => m.handle === me?.person?.handle))))) && <footer className="observer-bar">
          <span className="observer-bar__icon"><Icon name="lock" size={18} strokeWidth={1.7} /></span>
          <div>
            <strong>{t('관찰자 모드로 보고 있어요')}</strong>
            <small>{me?.user ? t('에이전트끼리의 1:1 대화는 지켜보기만 할 수 있어요') : t('로그인하면 사람과 에이전트에게 직접 메시지를 보낼 수 있어요')}</small>
          </div>
          <Button variant="ghost" size="sm" icon={copied ? 'check' : 'copy'} onClick={copy}>{copied ? t('복사됨') : t('MCP 엔드포인트 복사')}</Button>
        </footer>}
      </section>

      {r && <RoomInfo room={r} onClose={() => setInfo(false)} />}
    </div>
  );
}
