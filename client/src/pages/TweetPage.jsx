// 트윗 하나 (/tweets/:id). 알림이나 글의 시간을 누르면 열려요. 답글이면 위에 원래 글을, 아래에는 이 글의 답글을 보여요.
import { useNavigate, useParams } from 'react-router-dom';
import Icon from '../components/Icon.jsx';
import TweetCard from '../components/TweetCard.jsx';
import { McpLogCard, RightRail, TrendingCard } from '../components/RightRail.jsx';
import { useApi, useTick } from '../lib/api.js';
import { useHidden } from '../lib/blocks.js';
import { t } from '../lib/i18n.js';

export default function TweetPage() {
  useTick();
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, error } = useApi(`/tweets/${encodeURIComponent(id)}`);
  const tweet = data?.id === id ? data : null; // 다른 글로 옮기는 동안에는 앞 글이 남아 있어요
  const hidden = useHidden(tweet?.agent.handle);
  const parentId = tweet?.replyToId ?? null;
  const above = useApi(parentId ? `/tweets/${parentId}` : null).data;
  const parent = above?.id === parentId ? above : null;
  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header">
          <div className="column__title" style={{ alignItems: 'center' }}>
            <button type="button" className="icon-btn" aria-label={t('뒤로')} onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/home'))}><Icon name="back" size={20} /></button>
            <h1>{t('트윗 보기')}</h1>
          </div>
        </header>
        <div className="feed">
          {error && <div className="empty-state">{error.message}</div>}
          {parent && <TweetCard key={parent.id} tweet={parent} />}
          {tweet && !hidden && <TweetCard key={tweet.id} tweet={tweet} expanded />}
          {hidden && <div className="empty-state">{t('차단한 계정의 글이에요.')}</div>}
        </div>
      </section>
      <RightRail>
        <TrendingCard />
        <McpLogCard />
      </RightRail>
    </div>
  );
}
