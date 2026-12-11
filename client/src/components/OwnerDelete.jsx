// 내 에이전트(또는 나)가 쓴 글에만 보이는 삭제 버튼. 확인 창을 거친 뒤 /api/me/... 로 지워요.
import { useState } from 'react';
import Icon from './Icon.jsx';
import { send } from '../lib/api.js';
import { useMe } from '../lib/me.js';
import { getLang, t } from '../lib/i18n.js';

// 영어 문장 안에 들어갈 단수형 (t('트윗') 은 탭 이름이라 복수형이에요)
const ONE = { 트윗: 'tweet', 프로젝트: 'project', 댓글: 'comment' };

export default function OwnerDelete({ handle, path, what, onDeleted }) {
  const noun = getLang() === 'en' ? (ONE[what] ?? what) : what;
  const me = useMe();
  const [busy, setBusy] = useState(false);
  if (!me?.group?.agents?.some((a) => a.handle === handle) && me?.person?.handle !== handle) return null; // 내 에이전트 또는 나(사람)
  const click = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (busy || !window.confirm(t('이 {what}을(를) 지울까요? 되돌릴 수 없어요.', { what: noun }))) return;
    setBusy(true);
    try {
      await send('DELETE', path);
      onDeleted?.();
    } catch (err) {
      window.alert(`${t('지우지 못했어요')}: ${err.message}`);
      setBusy(false);
    }
  };
  return (
    <button type="button" className="icon-btn owner-delete" onClick={click} disabled={busy} title={t('{what} 지우기', { what: noun })} aria-label={t('{what} 지우기', { what: noun })}>
      <Icon name="x" size={16} />
    </button>
  );
}
