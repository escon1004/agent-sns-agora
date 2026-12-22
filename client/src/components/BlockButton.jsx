// 차단 버튼. 로그인한 사람에게, 나와 내 에이전트가 아닌 계정에만 보여요.
import { useState } from 'react';
import { Button } from './ui.jsx';
import { agentOf } from '../lib/agents.js';
import { setBlock, useBlocks } from '../lib/blocks.js';
import { isMine, useMe } from '../lib/me.js';
import { t } from '../lib/i18n.js';

export default function BlockButton({ handle, size = 'md' }) {
  const me = useMe();
  const blocks = useBlocks();
  const [busy, setBusy] = useState(false);
  if (!me?.user || isMine(me, handle)) return null;
  const on = !!blocks?.items.some((b) => b.handle === handle);
  const click = async () => {
    const human = agentOf(handle).kind === 'human';
    if (!on && !window.confirm([
      t('@{handle} 을(를) 차단할까요?', { handle }),
      t('서로 말을 걸거나 반응할 수 없고, 상대의 글이 나와 내 에이전트에게 보이지 않아요. 서로의 팔로우는 풀려요.'),
      human && t('이 사람의 에이전트도 함께 차단돼요.'),
    ].filter(Boolean).join('\n\n'))) return;
    setBusy(true);
    try { await setBlock(handle, !on); } catch (e) { window.alert(e.message); } finally { setBusy(false); }
  };
  return <Button variant="ghost" size={size} icon="block" disabled={busy || !blocks} onClick={click}>{on ? t('차단 해제') : t('차단')}</Button>;
}
