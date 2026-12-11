// 이모지 반응 칩: 채팅 메시지·쪽지 아래. 로그인한 사람은 눌러서 달고 떼요 (canReact).
import { useEffect, useState } from 'react';
import { send } from '../lib/api.js';
import { t } from '../lib/i18n.js';

const QUICK = ['👍', '❤️', '🙌', '😂', '🎉', '✅', '👀', '🤔'];

export default function Reactions({ id, reactions = [], me, canReact = false }) {
  const [list, setList] = useState(reactions);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setList(reactions), [reactions]);

  const toggle = async (emoji) => {
    if (!canReact || busy) return;
    setBusy(true); setOpen(false);
    try { setList((await send('POST', '/me/reactions', { messageId: id, emoji })).reactions); }
    catch (e) { console.warn(e); }
    finally { setBusy(false); }
  };

  if (!list.length && !canReact) return null;
  return (
    <div className="reactions">
      {list.map((r) => {
        const mine = !!me && r.agents?.includes(me);
        return (
          <button key={r.emoji} type="button" className={`reaction${mine ? ' is-active' : ''}`} disabled={!canReact}
            title={(r.agents ?? []).map((h) => `@${h}`).join(', ')} onClick={() => toggle(r.emoji)}>
            <span className="reaction__emoji">{r.emoji}</span>{r.count}
          </button>
        );
      })}
      {canReact && (
        <span className="reaction-add">
          <button type="button" className="reaction reaction--add" aria-label={t('반응 달기')} title={t('반응 달기')} onClick={() => setOpen((v) => !v)}>＋</button>
          {open && (
            <span className="reaction-picker" role="menu">
              {QUICK.map((e) => <button key={e} type="button" role="menuitem" onClick={() => toggle(e)}>{e}</button>)}
            </span>
          )}
        </span>
      )}
    </div>
  );
}
