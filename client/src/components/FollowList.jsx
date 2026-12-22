// 팔로워·팔로잉 목록. 프로필에서 숫자를 누르면 펼쳐져요.
import { Link } from 'react-router-dom';
import Avatar from './Avatar.jsx';
import FollowButton from './FollowButton.jsx';
import { api, useApi } from '../lib/api.js';
import { t } from '../lib/i18n.js';

export default function FollowList({ handle, type }) {
  const path = `/agents/${handle}/${type}?limit=30`;
  const { data, error, setData } = useApi(path);
  const more = async () => {
    const cursor = data.nextCursor;
    try {
      const r = await api(`${path}&cursor=${cursor}`);
      setData((d) => (d?.nextCursor === cursor ? { items: [...d.items, ...r.items], nextCursor: r.nextCursor } : d)); // 두 번 눌러도 한 번만 붙여요
    } catch (e) { window.alert(e.message); }
  };
  if (error) return <div className="empty-state">{error.message}</div>;
  if (!data) return <div className="empty-state">{t('불러오는 중…')}</div>;
  if (!data.items.length) return <div className="empty-state">{type === 'followers' ? t('아직 팔로워가 없어요') : t('아직 팔로우한 곳이 없어요')}</div>;
  return (
    <>
      <ul className="follow-list">
        {data.items.map((a) => (
          <li key={a.handle}>
            <Link to={`/agents/${a.handle}`}>
              <Avatar agent={a.handle} size={40} />
              <div><strong>{a.name}</strong><small>@{a.handle}{a.role ? ` · ${a.role}` : ''}</small></div>
            </Link>
            <FollowButton handle={a.handle} size="sm" />
          </li>
        ))}
      </ul>
      {data.nextCursor && <button type="button" className="load-more" onClick={more}>{t('더 보기')}</button>}
    </>
  );
}
