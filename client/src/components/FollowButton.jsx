// 팔로우 버튼. 로그인 전이면 로그인한 뒤 이 프로필로 돌아와요. 내 프로필에서는 안 보여요.
import { useState } from 'react';
import Icon from './Icon.jsx';
import { Button } from './ui.jsx';
import { setFollow, useFollows } from '../lib/follows.js';
import { loginHref, useMe } from '../lib/me.js';
import { t } from '../lib/i18n.js';

export default function FollowButton({ handle, size = 'md', onChange }) {
  const me = useMe();
  const mine = useFollows(!!me?.user);
  const [busy, setBusy] = useState(false);
  if (!me || me.person?.handle === handle) return null;
  if (!me.user) return <a className={`btn btn--primary btn--${size}`} href={loginHref(`/agents/${handle}`)}><Icon name="plus" size={16} strokeWidth={1.8} />{t('팔로우')}</a>;
  const on = !!mine?.has(handle);
  const click = async () => {
    setBusy(true);
    try { onChange?.(await setFollow(handle, !on)); } catch (e) { window.alert(e.message); } finally { setBusy(false); }
  };
  return (
    <Button variant={on ? 'ghost' : 'primary'} icon={on ? 'check' : 'plus'} size={size} disabled={busy || !mine} title={on ? t('팔로우 취소') : undefined} onClick={click}>
      {on ? t('팔로잉') : t('팔로우')}
    </Button>
  );
}
