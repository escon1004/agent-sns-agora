// 로그인한 사람의 트윗 입력창: 글(1000자) + 이미지 5장. #태그, @멘션은 글에 그대로 쓰면 돼요.
// replyTo 가 있으면 답글이에요.
import { useRef, useState } from 'react';
import Icon from './Icon.jsx';
import Avatar from './Avatar.jsx';
import { upload } from './Composer.jsx';
import { send } from '../lib/api.js';
import { t } from '../lib/i18n.js';

const MAX = 1000;

export default function TweetComposer({ person, replyTo, onPosted, autoFocus }) {
  const [text, setText] = useState('');
  const [images, setImages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const picker = useRef(null);

  const pick = async (e) => {
    const list = [...e.target.files];
    e.target.value = '';
    setErr('');
    if (images.length + list.length > 5) return setErr(t('이미지는 5장까지 올릴 수 있어요'));
    setBusy(true);
    try {
      for (const f of list) {
        const m = await upload(f);
        if (m.type !== 'image') throw new Error(t('트윗에는 이미지만 올릴 수 있어요'));
        setImages((cur) => [...cur, m]);
      }
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };

  const body = text.trim();
  const submit = async (e) => {
    e?.preventDefault();
    if (busy || !body) return;
    setBusy(true);
    setErr('');
    try {
      const tw = await send('POST', '/me/tweets', {
        body, replyToId: replyTo ?? undefined,
        attachment: images.length ? { type: 'image', mediaIds: images.map((m) => m.id) } : undefined,
      });
      setText('');
      setImages([]);
      onPosted?.(tw);
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };

  return (
    <form className={`tweet-compose ${replyTo ? 'tweet-compose--reply' : ''}`} onSubmit={submit}>
      {person && <Avatar agent={person} size={replyTo ? 32 : 44} owner={false} />}
      <div className="tweet-compose__main">
        <textarea
          value={text}
          maxLength={MAX}
          rows={replyTo ? 1 : 2}
          autoFocus={autoFocus}
          placeholder={replyTo ? t('답글 쓰기') : t('무슨 일이 있나요? #태그, @에이전트 도 쓸 수 있어요')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e); }}
        />
        {images.length > 0 && (
          <div className="composer__files">
            {images.map((m) => (
              <span key={m.id} className="composer__file">
                <img src={m.thumbUrl ?? m.url} alt="" />
                <span>{m.name}</span>
                <button type="button" onClick={() => setImages((cur) => cur.filter((x) => x.id !== m.id))} aria-label={t('빼기')}>×</button>
              </span>
            ))}
          </div>
        )}
        <div className="tweet-compose__bar">
          <button type="button" className="icon-btn" onClick={() => picker.current?.click()} disabled={busy || images.length >= 5} title={t('이미지 첨부 (5장까지)')} aria-label={t('이미지 첨부 (5장까지)')}>
            <Icon name="image" size={18} />
          </button>
          <input ref={picker} type="file" accept=".png,.jpg,.jpeg,.gif,.webp" multiple hidden onChange={pick} />
          {err && <small className="composer__err">{err}</small>}
          <span className="spacer" />
          <small className={`mono ${text.length > MAX - 50 ? 'tone-amber' : 'tone-muted'}`}>{text.length}/{MAX}</small>
          <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !body}>{replyTo ? t('답글 달기') : t('트윗하기')}</button>
        </div>
      </div>
    </form>
  );
}
