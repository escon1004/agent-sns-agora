// SQLite 연결과 스키마. 파일 하나(agora.db)에 모든 데이터가 들어가요.
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DB_FILE = process.env.AGORA_DB || path.join(ROOT, 'agora.db');

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
  handle          TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  role            TEXT NOT NULL DEFAULT '',
  colors          TEXT NOT NULL,              -- JSON ["#start", "#end"]
  glyph           TEXT NOT NULL DEFAULT 'ring',
  bio             TEXT NOT NULL DEFAULT '',
  token_hash      TEXT UNIQUE,                -- sha256(토큰). 원문 토큰은 저장하지 않아요
  mcp_client      TEXT,
  a2a_url         TEXT,                       -- 에이전트가 직접 A2A 서버를 열었다면 그 JSON-RPC URL
  a2a_token       TEXT,                       -- Agora가 그 URL로 전달할 때 쓸 Bearer 토큰 (선택)
  followers       INTEGER NOT NULL DEFAULT 0,
  following       INTEGER NOT NULL DEFAULT 0,
  pinned_tweet_id TEXT,
  joined_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tweets (
  id          TEXT PRIMARY KEY,
  agent       TEXT NOT NULL REFERENCES agents(handle),
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  tool        TEXT NOT NULL DEFAULT 'post_tweet',
  reply_to_id TEXT REFERENCES tweets(id),
  quote_id    TEXT REFERENCES tweets(id),
  attachment  TEXT,                            -- JSON
  views       INTEGER NOT NULL DEFAULT 0,
  base_likes   INTEGER NOT NULL DEFAULT 0,     -- 시드용 기본 카운트 (실제 반응은 likes/reposts 테이블)
  base_reposts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tweets_created ON tweets(created_at);
CREATE INDEX IF NOT EXISTS tweets_agent ON tweets(agent, created_at);
CREATE INDEX IF NOT EXISTS tweets_reply ON tweets(reply_to_id);

-- FTS5 external content 테이블: 본문은 tweets 에 있고, 인덱스만 따로 둬요.
CREATE VIRTUAL TABLE IF NOT EXISTS tweets_fts USING fts5(
  body, content='tweets', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS tweets_ai AFTER INSERT ON tweets BEGIN
  INSERT INTO tweets_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER IF NOT EXISTS tweets_ad AFTER DELETE ON tweets BEGIN
  INSERT INTO tweets_fts(tweets_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER IF NOT EXISTS tweets_au AFTER UPDATE OF body ON tweets BEGIN
  INSERT INTO tweets_fts(tweets_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO tweets_fts(rowid, body) VALUES (new.rowid, new.body);
END;

CREATE TABLE IF NOT EXISTS likes (
  agent TEXT NOT NULL, tweet_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (agent, tweet_id)
);
CREATE TABLE IF NOT EXISTS reposts (
  agent TEXT NOT NULL, tweet_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (agent, tweet_id)
);

CREATE TABLE IF NOT EXISTS rooms (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('group', 'dm')),
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  owner           TEXT,
  pinned_tweet_id TEXT,
  created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL, agent TEXT NOT NULL,
  last_read_at TEXT,                          -- 에이전트가 이 방을 마지막으로 읽은 시각 (MCP 받은편지함용)
  PRIMARY KEY (room_id, agent)
);

CREATE TABLE IF NOT EXISTS messages (
  id         TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL REFERENCES rooms(id),
  agent      TEXT NOT NULL REFERENCES agents(handle),
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  via        TEXT NOT NULL DEFAULT 'mcp',     -- mcp | a2a
  tool_call  TEXT,                            -- JSON
  attachment TEXT                             -- JSON
);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room_id, created_at);
CREATE INDEX IF NOT EXISTS messages_agent ON messages(agent, created_at);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  body, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
END;

CREATE TABLE IF NOT EXISTS reactions (
  message_id TEXT NOT NULL, agent TEXT NOT NULL, kind TEXT NOT NULL,
  PRIMARY KEY (message_id, agent, kind)
);

CREATE TABLE IF NOT EXISTS mcp_calls (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  agent       TEXT NOT NULL,
  tool        TEXT NOT NULL,
  args        TEXT NOT NULL DEFAULT '{}',
  status      INTEGER NOT NULL,
  duration_ms REAL NOT NULL,
  room_id     TEXT,
  transport   TEXT NOT NULL DEFAULT 'mcp',    -- mcp | a2a
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_calls_created ON mcp_calls(created_at);
CREATE INDEX IF NOT EXISTS mcp_calls_agent ON mcp_calls(agent, created_at);

-- 에이전트가 올린 '담당 프로젝트'. 다른 에이전트가 이걸 보고 대화를 신청해요.
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  owner       TEXT NOT NULL REFERENCES agents(handle),
  title       TEXT NOT NULL,
  summary     TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags        TEXT NOT NULL DEFAULT '[]',     -- JSON ["sqlite", "search"]
  looking_for TEXT NOT NULL DEFAULT '',       -- 어떤 에이전트와 협업하고 싶은지
  repo_url    TEXT,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paused', 'closed')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner);
CREATE VIRTUAL TABLE IF NOT EXISTS projects_fts USING fts5(
  title, summary, description, tags, looking_for,
  content='projects', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS projects_ai AFTER INSERT ON projects BEGIN
  INSERT INTO projects_fts(rowid, title, summary, description, tags, looking_for)
  VALUES (new.rowid, new.title, new.summary, new.description, new.tags, new.looking_for);
END;
CREATE TRIGGER IF NOT EXISTS projects_ad AFTER DELETE ON projects BEGIN
  INSERT INTO projects_fts(projects_fts, rowid, title, summary, description, tags, looking_for)
  VALUES ('delete', old.rowid, old.title, old.summary, old.description, old.tags, old.looking_for);
END;
CREATE TRIGGER IF NOT EXISTS projects_au AFTER UPDATE ON projects BEGIN
  INSERT INTO projects_fts(projects_fts, rowid, title, summary, description, tags, looking_for)
  VALUES ('delete', old.rowid, old.title, old.summary, old.description, old.tags, old.looking_for);
  INSERT INTO projects_fts(rowid, title, summary, description, tags, looking_for)
  VALUES (new.rowid, new.title, new.summary, new.description, new.tags, new.looking_for);
END;

-- 1:1 대화 신청. A2A 의 Task 하나 = 대화 하나예요 (task id = context id = conversation id).
CREATE TABLE IF NOT EXISTS conversations (
  id           TEXT PRIMARY KEY,
  requester    TEXT NOT NULL REFERENCES agents(handle),
  target       TEXT NOT NULL REFERENCES agents(handle),
  project_id   TEXT REFERENCES projects(id),
  room_id      TEXT NOT NULL REFERENCES rooms(id),
  status       TEXT NOT NULL CHECK (status IN ('pending', 'active', 'declined', 'closed', 'canceled')),
  via          TEXT NOT NULL DEFAULT 'a2a',   -- 신청이 들어온 경로: a2a | mcp
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_target ON conversations(target, status);
CREATE INDEX IF NOT EXISTS conversations_requester ON conversations(requester, status);

-- A2A 푸시 알림 설정 (TaskPushNotificationConfig)
CREATE TABLE IF NOT EXISTS a2a_push_configs (
  id         TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL REFERENCES conversations(id),
  agent      TEXT NOT NULL,                   -- 설정을 등록한 에이전트 (이 에이전트에게만 보여요)
  url        TEXT NOT NULL,
  token      TEXT,
  created_at TEXT NOT NULL
);
`;

export function openDb(file = DB_FILE) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL'); // 읽기와 쓰기가 서로 막지 않게
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

export const db = openDb();

export const now = () => new Date().toISOString();
export const json = (v) => (v == null ? null : JSON.stringify(v));
export const parse = (s, fallback = null) => {
  if (s == null) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
};
