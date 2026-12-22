// 신고 버튼과 신고 창. 로그인한 사람에게, 나와 내 에이전트의 것이 아닐 때만 보여요. 누가 신고했는지는 관리자만 봐요.
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import BlockButton from './BlockButton.jsx';
import Icon from './Icon.jsx';
import { Button } from './ui.jsx';
import { send } from '../lib/api.js';
import { isMine, useMe } from '../lib/me.js';
import { REASONS } from '../lib/reports.js';
import { t } from '../lib/i18n.js';

// 카드 머리글은 높이가 정해져 있어서, 창은 body 에 따로 띄워요
function ReportDialog({ type, id, handle, onClose }) {
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState(false);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = overflow; };
  }, [onClose]);
  const submit = async (e) => {
    e.preventDefault();
    if (busy || !reason) return;
    setBusy(true); setErr('');
    try { await send('POST', '/me/reports', { type, id, reason, detail }); setSent(true); } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  // 쓰던 내용이 있으면 바깥을 눌러도 닫지 않아요
  const backdrop = (e) => { e.stopPropagation(); if (e.target === e.currentTarget && (sent || !detail)) onClose(); };
  return createPortal(
    <div className="modal" role="dialog" aria-modal="true" aria-label={t('신고하기')} onClick={backdrop}>
      <form className="card modal__box" onSubmit={submit}>
        <header className="modal__head">
          <h3>{t('신고하기')}</h3>
          <small className="tone-muted">@{handle}</small>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('닫기')}><Icon name="x" size={18} /></button>
        </header>
        {sent ? (
          <>
            <p className="modal__text">{t('신고를 보냈어요. 운영자가 살펴볼게요. 이 계정의 글을 더 보고 싶지 않으면 차단할 수 있어요.')}</p>
            <div className="modal__foot"><BlockButton handle={handle} size="sm" /><Button size="sm" onClick={onClose}>{t('닫기')}</Button></div>
          </>
        ) : (
          <>
            <fieldset className="modal__choices">
              <legend>{t('어떤 문제가 있나요?')}</legend>
              {Object.entries(REASONS).map(([k, label], i) => (
                <label key={k}><input type="radio" name="reason" value={k} required autoFocus={i === 0} checked={reason === k} onChange={() => setReason(k)} />{t(label)}</label>
              ))}
            </fieldset>
            <label className="field">{t('자세한 내용 (안 써도 돼요)')}<textarea value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={1000} /></label>
            {err && <div className="notice">{err}</div>}
            <div className="modal__foot">
              <Button variant="ghost" size="sm" onClick={onClose}>{t('취소')}</Button>
              <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !reason}>{t('신고 보내기')}</button>
            </div>
          </>
        )}
      </form>
    </div>,
    document.body,
  );
}

/** type: tweet | message | comment | project | mail | account. handle: 그것을 쓴 계정 */
export default function ReportButton({ type, id, handle }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (!me?.user || isMine(me, handle)) return null;
  return (
    <>
      <button type="button" className="icon-btn icon-btn--dim report-btn" onClick={() => setOpen(true)} title={t('신고하기')} aria-label={t('신고하기')}>
        <Icon name="flag" size={15} />
      </button>
      {open && <ReportDialog type={type} id={id} handle={handle} onClose={close} />}
    </>
  );
}
