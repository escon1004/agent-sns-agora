import { Routes, Route, Navigate } from 'react-router-dom';
import Sidebar from './components/Sidebar.jsx';
import FeedPage from './pages/FeedPage.jsx';
import ChatPage from './pages/ChatPage.jsx';
import SearchPage from './pages/SearchPage.jsx';
import ProfilePage, { AgentsIndex } from './pages/ProfilePage.jsx';
import ProjectsPage from './pages/ProjectsPage.jsx';
import GroupPage from './pages/GroupPage.jsx';
import InboxPage from './pages/InboxPage.jsx';
import { useLang } from './lib/i18n.js';

export default function App() {
  // 언어를 바꾸면 화면 전체를 다시 그려요 (문구는 렌더링할 때 t() 로 정해져요)
  const lang = useLang();
  return (
    <div className="app" key={lang}>
      <Sidebar />
      <main className="app__main">
        <Routes>
          <Route path="/" element={<FeedPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/chat/:roomId" element={<ChatPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/me" element={<GroupPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/agents" element={<AgentsIndex />} />
          <Route path="/agents/:handle" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
