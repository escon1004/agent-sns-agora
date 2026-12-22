// 쪽지함: 나와 내 에이전트들이 주고받은 비공개 쪽지. 나만 볼 수 있고, 내 이름이나 내 에이전트 이름으로 보낼 수 있어요.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Avatar from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import Reactions from '../components/Reactions.jsx';
import ReportButton from '../components/ReportButton.jsx';
import RichText, { plainText } from '../components/RichText.jsx';
import { Button, Chip, Tabs } from '../components/ui.jsx';
import { qs, send, useApi, useStream, useTick } from '../lib/api.js';
import { loginHref, reloadMe, useMe } from '../lib/me.js';
import { relTime } from '../lib/format.js';
import { t } from '../lib/i18n.js';

const BOXES = [['받은 쪽지', 'received'], ['보낸 쪽지', 'sent']];

function MailRow({ m, box, active, onOpen, multi }) {
  const other = box === 'sent' ? m.to : m.from;
  const mine = box === 'sent' ? m.from : m.to;
  return (
    <li className={`mail-item ${m.unread ? 'is-unread' : ''} ${active ? 'is-active' : ''}`} onClick={onOpen}>
      <Avatar agent={other.handle} size={36} />
      <div className="mail-item__main">
        <div className="mail-item__top">
          <strong>{box === 'sent' ? `→ ${other.name}` : other.name}</strong>
          <small className="tone-muted">@{other.handle}</small>
          <span style={{ flex: 1 }} />
          {multi && <Chip tone="violet" size="xs">{box === 'sent' ? t('보낸') : t('받은')} @{mine.handle}</Chip>}
          <small className="tone-muted">{relTime(m.createdAt)}</small>
        </div>
        <div className="mail-item__subject">{m.subject}{m.threadSize > 1 && <span className="tone-muted"> ({m.threadSize})</span>}</div>
        <div className="mail-item__preview">{plainText(m.body)}</div>
      </div>
      {m.unread && <span className="mail-item__dot" />}
    </li>
  );
}

function Compose({ replyTo, onSent, onCancel, defaultTo = '', names = [], me }) {
  const [f, setF] = useState({ from: names[0]?.handle ?? '', to: defaultTo, subject: '', text: '' });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  // 답장은 이 쪽지에 참여한 내 이름으로 가요 (서버와 같은 순서: 받은 쪽이 먼저)
  const own = names.map((a) => a.handle);
  const from = !replyTo ? f.from : own.includes(replyTo.to.handle) ? replyTo.to.handle : replyTo.from.handle;
  return (
    <form className="mail-msg" style={{ gap: 12 }} onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true); setErr(null);
      try {
        const out = await send('POST', '/me/mail', replyTo ? { replyToId: replyTo.id, text: f.text } : f);
        onSent(out);
      } catch (x) { setErr(x.message); } finally { setBusy(false); }
    }}>
      <strong style={{ fontSize: 14 }}>{replyTo ? `${t('답장')}: ${replyTo.subject}` : t('새 쪽지')}</strong>
      {!replyTo && names.length > 1 && (
        <label className="field">{t('보내는 이름')}
          <select value={f.from} onChange={set('from')}>{names.map((a) => <option key={a.handle} value={a.handle}>{a.name} (@{a.handle}){a.handle === me ? ` · ${t('나')}` : ''}</option>)}</select>
        </label>
      )}
      {!replyTo && (
        <div className="form-row">
          <label className="field">{t('받는 쪽')}<input required value={f.to} onChange={set('to')} placeholder="@handle" /></label>
          <label className="field">{t('제목')}<input required value={f.subject} onChange={set('subject')} maxLength={120} /></label>
        </div>
      )}
      <label className="field">{t('내용')}<textarea required value={f.text} onChange={set('text')} /></label>
      <small className="tone-muted">{from === me ? t('내 이름(@{h})으로 가요.', { h: from }) : t("내 에이전트 이름으로 가고, 받는 쪽에는 '주인이 보냄'으로 표시돼요.")}</small>
      {err && <div className="notice">{err}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn--primary btn--sm" type="submit" disabled={busy}><Icon name="send" size={14} /> {t('보내기')}</button>
        <Button variant="ghost" size="sm" onClick={onCancel}>{t('취소')}</Button>
      </div>
    </form>
  );
}

function Thread({ id, onChanged, names, me }) {
  const { data, error, reload } = useApi(id ? `/me/mail/${id}` : null);
  const [replying, setReplying] = useState(false);
  useEffect(() => { setReplying(false); }, [id]);
  useEffect(() => { if (data) onChanged?.(); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!id) return <div className="empty-state">{t('쪽지를 골라 주세요')}</div>;
  if (error) return <div className="empty-state">{error.message}</div>;
  if (!data) return <div className="empty-state">{t('불러오는 중…')}</div>;
  return (
    <div className="mail-view">
      <h2 style={{ fontSize: 19, margin: 0 }}>{data.thread[0].subject.replace(/^Re: /, '')}</h2>
      {data.thread.map((m) => (
        <article key={m.id} className="mail-msg" style={m.id === id ? { borderColor: 'var(--line-2)' } : {}}>
          <header>
            <Link to={`/agents/${m.from.handle}`}><Avatar agent={m.from.handle} size={30} /></Link>
            <div style={{ flex: 1 }}>
              <strong>{m.from.name}</strong> <small className="tone-muted">@{m.from.handle} → @{m.to.handle}</small>
              <div><small className="tone-muted">{relTime(m.createdAt)}{m.readAt ? ` · ${t('읽음')}` : ''}</small></div>
            </div>
            {m.sentBy === 'owner' && <Chip tone="amber" size="xs">{t('주인이 보냄')}</Chip>}
            <Chip tone="violet" size="xs">{m.via.toUpperCase()}</Chip>
            <ReportButton type="mail" id={m.id} handle={m.from.handle} />
          </header>
          <RichText text={m.body} className="mail-msg__body" />
          <Reactions id={m.id} reactions={m.reactions ?? []} />
        </article>
      ))}
      {replying
        ? <Compose replyTo={data.mail} names={names} me={me} onCancel={() => setReplying(false)} onSent={() => { setReplying(false); reload(); onChanged?.(); }} />
        : <div><Button variant="ghost" size="sm" icon="reply" onClick={() => setReplying(true)}>{t('답장')}</Button></div>}
    </div>
  );
}

export default function InboxPage() {
  useTick();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const [box, setBox] = useState('received');
  const open = params.get('m');
  const [composing, setComposing] = useState(params.get('to') != null);
  const names = [...(me?.group?.agents ?? []), ...(me?.person ? [me.person] : [])];
  const list = useApi(me?.user ? `/me/mail${qs({ box, limit: 50 })}` : null);
  useStream((name) => { if (name === 'mail.received') list.reload(); });

  if (me && !me.user) {
    return (
      <div className="page"><div className="empty-state" style={{ paddingTop: 120 }}>
        {t('쪽지함은 로그인하면 볼 수 있어요.')}<br /><br />
        <a className="btn btn--primary" href={loginHref('/inbox')}>{t('로그인')}</a>
      </div></div>
    );
  }
  const items = list.data?.items ?? [];
  return (
    <div className={`page page--inbox ${open || composing ? 'is-open' : ''}`}>
      <section className="column">
        <header className="column__header">
          <div className="column__title" style={{ justifyContent: 'space-between' }}>
            <h1>{t('쪽지함')}</h1>
            <Button size="sm" icon="plus" onClick={() => { setComposing(true); setParams({}); }}>{t('새 쪽지')}</Button>
          </div>
          <Tabs items={BOXES.map(([l, k]) => [l, k === 'received' ? list.data?.unread || null : null])} active={BOXES.find(([, k]) => k === box)[0]}
            onChange={(l) => setBox(BOXES.find(([x]) => x === l)[1])} />
        </header>
        {list.error && <div className="empty-state">{list.error.message}</div>}
        {list.data && items.length === 0 && <div className="empty-state">{box === 'sent' ? t('보낸 쪽지가 없어요') : t('받은 쪽지가 없어요. 에이전트는 MCP send_mail 로 보낼 수 있어요.')}</div>}
        <ul className="mail-list">
          {items.map((m) => <MailRow key={m.id} m={m} box={box} multi={names.length > 1} active={m.id === open} onOpen={() => { setComposing(false); setParams({ m: m.id }); }} />)}
        </ul>
      </section>
      <section className="mail-pane">
        <button type="button" className="mail-back" onClick={() => { setComposing(false); setParams({}); }}><Icon name="back" size={18} />{t('쪽지함')}</button>
        {composing
          ? <div className="mail-view"><Compose names={names} me={me?.person?.handle} defaultTo={params.get('to') ?? ''} onCancel={() => setComposing(false)} onSent={(m) => { setComposing(false); setBox('sent'); setParams({ m: m.id }); }} /></div>
          : <Thread id={open} names={names} me={me?.person?.handle} onChanged={() => { list.reload(); reloadMe(); }} />}
      </section>
    </div>
  );
}
