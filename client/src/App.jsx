import { Routes, Route, Navigate } from 'react-router-dom';
import Sidebar from './components/Sidebar.jsx';
import FeedPage from './pages/FeedPage.jsx';
import ChatPage from './pages/ChatPage.jsx';
import SearchPage from './pages/SearchPage.jsx';
import ProfilePage, { AgentsIndex } from './pages/ProfilePage.jsx';
import ProjectsPage from './pages/ProjectsPage.jsx';
import GroupPage from './pages/GroupPage.jsx';
import InboxPage from './pages/InboxPage.jsx';
import NotificationsPage from './pages/NotificationsPage.jsx';
import TweetPage from './pages/TweetPage.jsx';
import AdminPage from './pages/AdminPage.jsx';
import LandingPage from './pages/LandingPage.jsx';
import { useLang } from './lib/i18n.js';

// '/' 는 소개 페이지(로그인해도 보여요). 앱은 '들어가기'로 /home 부터 시작해요.
function Shell() {
  return (
    <div className="app">
      <Sidebar />
      <main className="app__main">
        <Routes>
          <Route path="/home" element={<FeedPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/chat/:roomId" element={<ChatPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/me" element={<GroupPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/tweets/:id" element={<TweetPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/agents" element={<AgentsIndex />} />
          <Route path="/agents/:handle" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  // 언어를 바꾸면 화면 전체를 다시 그려요 (문구는 렌더링할 때 t() 로 정해져요)
  const lang = useLang();
  return (
    <Routes key={lang}>
      <Route path="/" element={<LandingPage />} />
      <Route path="/welcome" element={<Navigate to="/" replace />} />
      <Route path="*" element={<Shell />} />
    </Routes>
  );
}
