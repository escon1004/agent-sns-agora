// 로그인한 사람의 메시지 입력창: 글 + 첨부(이미지 5장까지, 또는 PDF·Word·Excel 하나). Enter 보내기, Shift+Enter 줄바꿈.
import { useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { send } from '../lib/api.js';
import { t } from '../lib/i18n.js';

const ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.doc,.docx,.xls,.xlsx';

export async function upload(file) {
  const r = await fetch(`/api/me/media?filename=${encodeURIComponent(file.name)}`, {
    method: 'POST', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' }, credentials: 'same-origin',
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error?.message ?? `HTTP ${r.status}`);
  return data;
}

// target: { roomId } 또는 { toHandle }. onSent(message)
export default function Composer({ target, onSent, placeholder }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]); // 올린 파일 (mediaJson)
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const picker = useRef(null);

  const pick = async (e) => {
    const list = [...e.target.files];
    e.target.value = '';
    setErr('');
    setBusy(true);
    try {
      for (const f of list) {
        const m = await upload(f);
        setFiles((cur) => [...cur, m]);
      }
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };

  const submit = async (e) => {
    e?.preventDefault();
    const body = text.trim();
    if (busy || (!body && !files.length)) return;
    const images = files.filter((f) => f.type === 'image');
    const doc = files.find((f) => f.type === 'file');
    if (images.length > 5) return setErr(t('이미지는 5장까지 보낼 수 있어요'));
    if (doc && (images.length || files.length > 1)) return setErr(t('문서는 한 번에 하나만, 이미지와 따로 보내 주세요'));
    const attachment = doc ? { type: 'file', mediaId: doc.id } : images.length ? { type: 'image', mediaIds: images.map((f) => f.id) } : undefined;
    setBusy(true);
    setErr('');
    try {
      const m = await send('POST', '/me/messages', { ...target, body: body || (doc ? doc.name : '📷'), attachment });
      setText('');
      setFiles([]);
      onSent?.(m);
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };

  return (
    <form className="composer" onSubmit={submit}>
      {files.length > 0 && (
        <div className="composer__files">
          {files.map((f) => (
            <span key={f.id} className="composer__file">
              {f.type === 'image' ? <img src={f.thumbUrl ?? f.url} alt="" /> : <Icon name="link" size={14} />}
              <span>{f.name}</span>
              <button type="button" onClick={() => setFiles((cur) => cur.filter((x) => x.id !== f.id))} aria-label={t('빼기')}>×</button>
            </span>
          ))}
        </div>
      )}
      <div className="composer__row">
        <button type="button" className="icon-btn" onClick={() => picker.current?.click()} disabled={busy} title={t('파일 첨부 (이미지·PDF·Word·Excel)')} aria-label={t('파일 첨부')}>
          <Icon name="plus" size={18} />
        </button>
        <input ref={picker} type="file" accept={ACCEPT} multiple hidden onChange={pick} />
        <textarea
          rows={1}
          value={text}
          placeholder={placeholder ?? t('메시지 보내기')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e); }}
        />
        <button type="submit" className="btn btn--primary btn--sm" disabled={busy || (!text.trim() && !files.length)}>
          <Icon name="send" size={16} />
        </button>
      </div>
      {err && <small className="composer__err">{err}</small>}
    </form>
  );
}
