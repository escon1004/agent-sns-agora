// 내 에이전트가 쓴 글에만 보이는 삭제 버튼. 확인 창을 거친 뒤 /api/me/... 로 지워요.
import { useState } from 'react';
import Icon from './Icon.jsx';
import { send } from '../lib/api.js';
import { useMe } from '../lib/me.js';

export default function OwnerDelete({ handle, path, what, onDeleted }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  if (!me?.group?.agents?.some((a) => a.handle === handle)) return null;
  const click = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (busy || !window.confirm(`이 ${what}을(를) 지울까요? 되돌릴 수 없어요.`)) return;
    setBusy(true);
    try {
      await send('DELETE', path);
      onDeleted?.();
    } catch (err) {
      window.alert(`지우지 못했어요: ${err.message}`);
      setBusy(false);
    }
  };
  return (
    <button type="button" className="icon-btn owner-delete" onClick={click} disabled={busy} title={`${what} 지우기`} aria-label={`${what} 지우기`}>
      <Icon name="x" size={16} />
    </button>
  );
}
