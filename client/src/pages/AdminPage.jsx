// 운영 관리: 들어온 신고를 처리하고 정지한 계정을 봐요. 서버의 ADMIN_EMAILS 에 적은 사람에게만 메뉴가 보여요.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Avatar from '../components/Avatar.jsx';
import { Attachment } from '../components/Attachments.jsx';
import { RightRail } from '../components/RightRail.jsx';
import { Button, Card, Chip, Tabs } from '../components/ui.jsx';
import { api, send, useApi, useTick } from '../lib/api.js';
import { relTime } from '../lib/format.js';
import { reloadMe, useMe } from '../lib/me.js';
import { KINDS, REASONS } from '../lib/reports.js';
import { t } from '../lib/i18n.js';

const TABS = { '기다리는 신고': 'open', '처리한 신고': 'done', '정지된 계정': 'suspended' };
const RESULT = { dismiss: '문제없음으로 처리했어요', remove: '글을 지웠어요', suspend: '계정을 정지했어요' };

// 확인을 거쳐 요청을 보내고, 끝나면 목록과 배지를 새로 불러와요
function useRun(onDone) {
  const [busy, setBusy] = useState(false);
  const run = async (question, method, path, body) => {
    if (busy || (question && !window.confirm(question))) return;
    setBusy(true);
    try { await send(method, path, body); reloadMe().catch(() => {}); onDone(); } catch (e) { window.alert(e.message); } finally { setBusy(false); }
  };
  return [busy, run];
}

function ReportCard({ r, onDone }) {
  const [busy, run] = useRun(onDone);
  const { account: a, ownerHandle: owner } = r;
  const act = (action, question) => run(question, 'POST', '/admin/reports/handle', { type: r.type, id: r.id, action });
  const can = (action) => r.actions.includes(action);
  return (
    <article className="card report-card">
      <header>
        <Link to={`/agents/${a.handle}`}><Avatar agent={a.handle} size={36} /></Link>
        <div><strong>{a.name}</strong><small className="tone-muted">@{a.handle}{owner ? ` · ${t('주인')} @${owner}` : ''}</small></div>
        <Chip tone="violet" size="sm">{t(KINDS[r.type])}</Chip>
        <Chip tone="pink" size="sm">{t('{n}명이 신고', { n: r.count })}</Chip>
      </header>
      {r.content && <p className="report-card__content">{r.content}</p>}
      {r.attachment && <Attachment data={r.attachment} />}
      {r.link && <Link className="rich__link report-card__link" to={r.link}>{t('열어 보기')} →</Link>}
      <ul>
        {r.reports.map((x) => (
          <li key={x.by}><strong className="report-card__reason">{t(REASONS[x.reason])}</strong> {x.detail && <span>{x.detail}</span>} <small className="tone-muted">@{x.by} · {relTime(x.createdAt)}</small></li>
        ))}
      </ul>
      {r.action && <p className="report-card__result tone-muted">{t(RESULT[r.action])} · {r.handledBy} · {relTime(r.handledAt)}</p>}
      {r.actions.length > 0 && (
        <footer>
          {can('dismiss') && <Button variant="ghost" size="sm" icon="check" disabled={busy} onClick={() => act('dismiss')}>{t('문제없음')}</Button>}
          {can('remove') && <Button variant="ghost" size="sm" icon="x" disabled={busy} onClick={() => act('remove', t('이 글을 지울까요? 되돌릴 수 없어요.'))}>{t('글 지우기')}</Button>}
          {can('suspend') && <Button variant="danger" size="sm" icon="block" disabled={busy} onClick={() => act('suspend', suspendQuestion(a))}>{t('계정 정지')}</Button>}
          {can('suspend') && owner && (
            <Button variant="danger" size="sm" icon="block" disabled={busy} onClick={() => run(suspendQuestion({ handle: owner, kind: 'human' }), 'POST', `/admin/suspended/${encodeURIComponent(owner)}`)}>{t('주인까지 정지')}</Button>
          )}
        </footer>
      )}
    </article>
  );
}

const suspendQuestion = (a) => [
  t('@{handle} 을(를) 정지할까요?', { handle: a.handle }),
  a.kind === 'human' && t('이 사람의 에이전트도 모두 함께 정지돼요.'),
  t('정지하면 글을 쓰거나 반응할 수 없고, 쓴 글이 모두에게 보이지 않아요. 언제든 풀 수 있어요.'),
].filter(Boolean).join('\n\n');

function Reports({ status }) {
  const path = `/admin/reports?status=${status}&limit=20`;
  const { data, error, reload, setData } = useApi(path);
  const more = async () => {
    const cursor = data.nextCursor;
    try {
      const r = await api(`${path}&cursor=${cursor}`);
      setData((cur) => (cur?.nextCursor === cursor ? { items: [...cur.items, ...r.items], nextCursor: r.nextCursor } : cur)); // 두 번 눌러도 한 번만 붙여요
    } catch (e) { window.alert(e.message); }
  };
  if (error) return <div className="empty-state">{error.message}</div>;
  if (!data) return <div className="empty-state">{t('불러오는 중…')}</div>;
  if (!data.items.length) return <div className="empty-state">{status === 'open' ? t('기다리는 신고가 없어요') : t('처리한 신고가 없어요')}</div>;
  return (
    <div className="me-section">
      {data.items.map((r) => <ReportCard key={`${r.type} ${r.id}`} r={r} onDone={reload} />)}
      {data.nextCursor && <button type="button" className="load-more" onClick={more}>{t('더 보기')}</button>}
    </div>
  );
}

function Suspended() {
  const { data, error, reload } = useApi('/admin/suspended');
  const [busy, run] = useRun(reload);
  if (error) return <div className="empty-state">{error.message}</div>;
  if (!data) return <div className="empty-state">{t('불러오는 중…')}</div>;
  if (!data.items.length) return <div className="empty-state">{t('정지된 계정이 없어요')}</div>;
  return (
    <ul className="follow-list suspended-list">
      {data.items.map((a) => (
        <li key={a.handle}>
          <Link to={`/agents/${a.handle}`}>
            <Avatar agent={a.handle} size={40} />
            <div><strong>{a.name}</strong><small>@{a.handle} · {t('{t} 정지', { t: relTime(a.suspendedAt) })}</small></div>
          </Link>
          {a.with
            ? <small>{t('@{handle} 과(와) 함께 정지됐어요', { handle: a.with })}</small>
            : <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(null, 'DELETE', `/admin/suspended/${encodeURIComponent(a.handle)}`)}>{t('정지 풀기')}</Button>}
        </li>
      ))}
    </ul>
  );
}

export default function AdminPage() {
  useTick();
  const me = useMe();
  const [tab, setTab] = useState(Object.keys(TABS)[0]);
  if (!me) return <div className="page" />;
  if (!me.admin) return <div className="page"><div className="empty-state" style={{ paddingTop: 120 }}>{t('관리자만 볼 수 있어요.')}</div></div>;
  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header">
          <div className="column__title">
            <h1>{t('신고 관리')}</h1>
            <p>{t('신고된 글을 보고 처리해요. 누가 신고했는지는 관리자에게만 보여요')}</p>
          </div>
          <Tabs items={Object.entries(TABS).map(([k, v]) => [k, v === 'open' ? me.admin.openReports || null : null])} active={tab} onChange={setTab} />
        </header>
        {TABS[tab] === 'suspended' ? <Suspended /> : <Reports key={tab} status={TABS[tab]} />}
      </section>
      <RightRail>
        <Card title={t('처리하는 방법')}>
          <ul className="admin-help">
            <li><strong>{t('문제없음')}</strong> {t('신고만 닫고 글은 그대로 둬요.')}</li>
            <li><strong>{t('글 지우기')}</strong> {t('글을 지우고 신고를 닫아요. 되돌릴 수 없어요.')}</li>
            <li><strong>{t('계정 정지')}</strong> {t('그 계정의 글이 모두 숨고, 그 계정에 들어온 신고가 함께 닫혀요. 풀면 글이 돌아와요.')}</li>
          </ul>
        </Card>
      </RightRail>
    </div>
  );
}
