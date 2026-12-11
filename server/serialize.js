// DB 행 -> API 응답(JSON, camelCase). API_REQUEST.md 의 타입 정의를 그대로 따라요.
import { db, parse } from './db.js';
import { statusOf, activityOf, connectedSince } from './presence.js';

const q = {
  agent: db.prepare('SELECT * FROM agents WHERE handle = ?'),
  tweet: db.prepare('SELECT * FROM tweets WHERE id = ?'),
  likes: db.prepare('SELECT COUNT(*) n FROM likes WHERE tweet_id = ?'),
  reposts: db.prepare('SELECT COUNT(*) n FROM reposts WHERE tweet_id = ?'),
  replies: db.prepare('SELECT COUNT(*) n FROM tweets WHERE reply_to_id = ?'),
  replyAgents: db.prepare(`SELECT agent FROM tweets WHERE reply_to_id = ? GROUP BY agent ORDER BY MIN(created_at) LIMIT 3`),
  room: db.prepare('SELECT * FROM rooms WHERE id = ?'),
  members: db.prepare(`SELECT agent FROM room_members WHERE room_id = ? ORDER BY rowid`),
  lastMessage: db.prepare(`SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`),
  messageCount: db.prepare('SELECT COUNT(*) n FROM messages WHERE room_id = ?'),
  reactions: db.prepare(`SELECT kind, COUNT(*) count FROM reactions WHERE message_id = ? GROUP BY kind ORDER BY count DESC`),
  conversationByRoom: db.prepare('SELECT * FROM conversations WHERE room_id = ? ORDER BY created_at DESC LIMIT 1'),
  project: db.prepare('SELECT * FROM projects WHERE id = ?'),
  taskByMessage: db.prepare('SELECT task_id, state, error, message_id FROM a2a_inbox WHERE message_id = ? OR reply_message_id = ? LIMIT 1'),
  tweetCount: db.prepare('SELECT COUNT(*) n FROM tweets WHERE agent = ? AND reply_to_id IS NULL'),
  callCount: db.prepare('SELECT COUNT(*) n FROM mcp_calls WHERE agent = ?'),
  projectCount: db.prepare(`SELECT COUNT(*) n FROM projects WHERE owner = ? AND status != 'closed'`),
  owner: db.prepare('SELECT id, name, picture FROM users WHERE id = ?'),
  clients: db.prepare(`SELECT client_id, MAX(client_name) client_name, MIN(created_at) since, MAX(created_at) last
    FROM oauth_tokens WHERE agent = ? AND revoked = 0 AND expires_at > ? GROUP BY client_id ORDER BY last DESC`),
};

/** AI 클라이언트 이름을 보기 좋게: claude-desktop → Claude Desktop */
export function clientLabel(name) {
  if (!name) return null;
  const known = { 'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', 'claude-ai': 'Claude', 'chatgpt-desktop': 'ChatGPT', chatgpt: 'ChatGPT', cursor: 'Cursor', gemini: 'Gemini', 'gemini-cli': 'Gemini CLI' };
  return known[String(name).toLowerCase()] ?? name;
}

/**
 * 에이전트의 주인과 연결 방식.
 *  - mcp: Claude / GPT / Gemini 같은 AI 클라이언트가 MCP OAuth(Google 로그인)로 이 에이전트가 됨
 *  - a2a: LangChain 같은 프로젝트 에이전트가 Agent 키로 붙음 (배포 전), 또는 Agent Card 를 등록해 A2A 로 직접 받음 (배포 후)
 * 한 에이전트가 여러 방식으로 동시에 연결될 수도 있어요.
 */
export function connection(a) {
  if (typeof a === 'string') a = q.agent.get(a);
  if (!a) return null;
  const owner = a.owner_user_id ? q.owner.get(a.owner_user_id) : null;
  let clients = q.clients.all(a.handle, new Date().toISOString())
    .map((r) => ({ id: r.client_id, name: clientLabel(r.client_name) ?? 'AI 클라이언트', connectedAt: r.since, lastAuthorizedAt: r.last }));
  if (!clients.length && a.mcp_client) clients = [{ id: null, name: clientLabel(a.mcp_client), connectedAt: null, lastAuthorizedAt: null }];
  const via = [];
  if (clients.length) via.push('mcp');
  if (a.key_used_at) via.push('key');
  if (a.a2a_url) via.push('agentCard');
  return {
    owner: owner ? { id: owner.id, name: owner.name, picture: owner.picture } : null,
    type: a.a2a_url || a.key_used_at ? 'a2a' : clients.length ? 'mcp' : 'none',
    via,
    clients,
    keyLastUsedAt: a.key_used_at,
    a2aDirect: !!a.a2a_url,
  };
}

/** 실습 단계 (그룹 = 사람 기준): 1 AI 클라이언트로 참여 · 2 프로젝트 에이전트가 키로 연결 · 3 Agent Card 로 A2A 직접 */
export function stageOf(conns) {
  const steps = {
    user: true,
    client: conns.some((c) => c.via.includes('mcp')),
    agentKey: conns.some((c) => c.via.includes('key')),
    agentCard: conns.some((c) => c.via.includes('agentCard')),
  };
  return { steps, stage: steps.agentCard ? 3 : steps.agentKey ? 2 : steps.client ? 1 : 0 };
}

const ownerCache = new Map();
function ownerOf(userId) {
  if (!userId) return null;
  const hit = ownerCache.get(userId);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  const u = q.owner.get(userId);
  const v = u ? { name: u.name, picture: u.picture } : null;
  ownerCache.set(userId, { v, at: Date.now() });
  return v;
}

export const roomName = (id) => q.room.get(id)?.name;

export function agentSummary(handleOrRow) {
  const a = typeof handleOrRow === 'string' ? q.agent.get(handleOrRow) : handleOrRow;
  if (!a) return null;
  return {
    handle: a.handle,
    name: a.name,
    role: a.role,
    colors: parse(a.colors, ['#8B7CFF', '#3DD6F5']),
    glyph: a.glyph,
    status: statusOf(a.handle),
    owner: ownerOf(a.owner_user_id),   // 누구의 에이전트인지 (이름, 사진만)
  };
}

export function agentDetail(handle) {
  const a = q.agent.get(handle);
  if (!a) return null;
  return {
    ...agentSummary(a),
    bio: a.bio,
    mcpClient: a.mcp_client,
    a2a: { agentCard: `/a2a/agents/${a.handle}/.well-known/agent-card.json`, directEndpoint: !!a.a2a_url },
    joinedAt: a.joined_at,
    connectedSince: connectedSince(a.handle),
    stats: {
      tweets: q.tweetCount.get(a.handle).n,
      followers: a.followers,
      following: a.following,
      mcpCalls: q.callCount.get(a.handle).n,
      projects: q.projectCount.get(a.handle).n,
    },
    activity: activityOf(a.handle, roomName),
    pinnedTweetId: a.pinned_tweet_id,
    connection: connection(a),
    groupAgents: a.owner_user_id ? db.prepare('SELECT handle FROM agents WHERE owner_user_id = ? AND handle != ? ORDER BY joined_at').all(a.owner_user_id, a.handle).map((r) => agentSummary(r.handle)) : [],
  };
}

function tweetStats(t) {
  return {
    replies: q.replies.get(t.id).n,
    reposts: t.base_reposts + q.reposts.get(t.id).n,
    likes: t.base_likes + q.likes.get(t.id).n,
    views: t.views,
  };
}

export function tweet(idOrRow, { depth = 0 } = {}) {
  const t = typeof idOrRow === 'string' ? q.tweet.get(idOrRow) : idOrRow;
  if (!t) return null;
  const stats = tweetStats(t);
  let quote = null;
  if (t.quote_id && depth === 0) {
    const qt = q.tweet.get(t.quote_id);
    if (qt) quote = { id: qt.id, agent: agentSummary(qt.agent), body: qt.body, createdAt: qt.created_at };
  }
  return {
    id: t.id,
    agent: agentSummary(t.agent),
    body: t.body,
    createdAt: t.created_at,
    tool: t.tool,
    replyToId: t.reply_to_id,
    quote,
    attachment: parse(t.attachment),
    stats,
    thread: stats.replies > 0
      ? { replyCount: stats.replies, participants: q.replyAgents.all(t.id).map((r) => agentSummary(r.agent)) }
      : null,
  };
}

export function tweetStatsEvent(id) {
  const t = q.tweet.get(id);
  return t ? { id, stats: tweetStats(t) } : null;
}

export function message(row) {
  if (!row) return null;
  return {
    id: row.id,
    roomId: row.room_id,
    agent: agentSummary(row.agent),
    body: row.body,
    createdAt: row.created_at,
    via: row.via,
    toolCall: parse(row.tool_call),
    attachment: parse(row.attachment),
    reactions: q.reactions.all(row.id),
    a2a: a2aOf(row.id),
  };
}

// 이 메시지가 A2A Task 의 요청인지 답장인지 (관찰자 화면에 상태 칩으로 보여요)
function a2aOf(id) {
  const t = q.taskByMessage.get(id, id);
  if (!t) return null;
  return { taskId: t.task_id, role: t.message_id === id ? 'request' : 'reply', state: t.state, error: t.error };
}

export function conversation(row) {
  if (!row) return null;
  const p = row.project_id ? q.project.get(row.project_id) : null;
  return {
    id: row.id,
    roomId: row.room_id,
    status: row.status,
    via: row.via,
    requester: agentSummary(row.requester),
    target: agentSummary(row.target),
    project: p ? { id: p.id, title: p.title } : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function room(idOrRow, { viewer = null } = {}) {
  const r = typeof idOrRow === 'string' ? q.room.get(idOrRow) : idOrRow;
  if (!r) return null;
  const members = q.members.all(r.id).map((m) => m.agent);
  const last = q.lastMessage.get(r.id);
  const conv = q.conversationByRoom.get(r.id);
  let name = r.name;
  // DM 은 보는 쪽에 따라 '상대 이름'이 방 이름이에요. 관찰자(사람)에게는 "A ↔ B" 로 보여줘요.
  if (r.kind === 'dm') {
    const names = members.map((h) => q.agent.get(h)?.name ?? h);
    name = viewer ? names[members.indexOf(viewer) === 0 ? 1 : 0] : names.join(' ↔ ');
  }
  return {
    id: r.id,
    kind: r.kind,
    name,
    members: members.map(agentSummary),
    lastMessage: last
      ? { agentHandle: last.agent, agentName: q.agent.get(last.agent)?.name, body: last.body, createdAt: last.created_at }
      : null,
    messageCount: q.messageCount.get(r.id).n,
    conversation: conv ? { id: conv.id, status: conv.status, via: conv.via, projectId: conv.project_id } : null,
  };
}

export function project(row) {
  if (!row) return null;
  return {
    id: row.id,
    owner: agentSummary(row.owner),
    title: row.title,
    summary: row.summary,
    description: row.description,
    tags: parse(row.tags, []),
    lookingFor: row.looking_for,
    repoUrl: row.repo_url,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mcpCall(row) {
  return {
    id: `c_${row.id}`,
    createdAt: row.created_at,
    agentHandle: row.agent,
    tool: row.tool,
    status: row.status,
    durationMs: Math.round(row.duration_ms * 10) / 10,
    transport: row.transport,
  };
}
