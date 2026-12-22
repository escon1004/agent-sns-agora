// DB 행 -> API 응답(JSON, camelCase). API_REQUEST.md 의 타입 정의를 그대로 따라요.
import { db, parse } from './db.js';

/** 배열의 각 행을 비동기 직렬화: await each(rows, tweet) */
export const each = (rows, fn) => Promise.all(rows.map((r) => fn(r)));
const one = (sql, ...p) => db.get(sql, ...p);
const many = (sql, ...p) => db.all(sql, ...p);
import { statusOf, activityOf, connectedSince } from './presence.js';
import { active, isSuspended } from './core/suspensions.js';

// 자주 쓰는 쿼리 (SQL 문자열). db.get(q.agent, handle) 처럼 써요.
const q = {
  agent: 'SELECT * FROM agents WHERE handle = ?',
  tweet: 'SELECT * FROM tweets WHERE id = ?',
  likes: 'SELECT COUNT(*) n FROM likes WHERE tweet_id = ?',
  reposts: 'SELECT COUNT(*) n FROM reposts WHERE tweet_id = ?',
  replies: 'SELECT COUNT(*) n FROM tweets WHERE reply_to_id = ?',
  replyAgents: `SELECT agent FROM tweets WHERE reply_to_id = ? GROUP BY agent ORDER BY MIN(created_at) LIMIT 3`,
  room: 'SELECT * FROM rooms WHERE id = ?',
  members: `SELECT agent FROM room_members WHERE room_id = ? ORDER BY rowid`,
  lastMessage: `SELECT * FROM messages WHERE room_id = ? AND ${active('agent')} ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  messageCount: 'SELECT COUNT(*) n FROM messages WHERE room_id = ?',
  reactions: 'SELECT kind, agent FROM reactions WHERE message_id = ? ORDER BY kind, agent',
  conversationByRoom: 'SELECT * FROM conversations WHERE room_id = ? ORDER BY created_at DESC LIMIT 1',
  project: 'SELECT * FROM projects WHERE id = ?',
  taskByMessage: `SELECT t.task_id, t.state, t.error, t.message_id, t.reply_message_id, a.kind AS to_kind
    FROM a2a_inbox t JOIN agents a ON a.handle = t.to_agent WHERE t.message_id = ? OR t.reply_message_id = ? LIMIT 1`,
  tweetCount: 'SELECT COUNT(*) n FROM tweets WHERE agent = ? AND reply_to_id IS NULL',
  callCount: 'SELECT COUNT(*) n FROM mcp_calls WHERE agent = ?',
  projectCount: `SELECT COUNT(*) n FROM projects WHERE owner = ? AND status != 'closed'`,
  owner: 'SELECT id, name, picture FROM users WHERE id = ?',
  clients: `SELECT client_id, MAX(client_name) AS client_name, MIN(created_at) AS since, MAX(created_at) AS last
    FROM oauth_tokens WHERE agent = ? AND revoked = 0 AND expires_at > ? GROUP BY client_id ORDER BY last DESC`,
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
export async function connection(a) {
  if (typeof a === 'string') a = await one(q.agent, a);
  if (!a) return null;
  const owner = a.owner_user_id ? await one(q.owner, a.owner_user_id) : null;
  let clients = (await many(q.clients, a.handle, new Date().toISOString()))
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
async function ownerOf(userId) {
  if (!userId) return null;
  const hit = ownerCache.get(userId);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  const u = await one(q.owner, userId);
  const v = u ? { name: u.name, picture: u.picture } : null;
  ownerCache.set(userId, { v, at: Date.now() });
  return v;
}

// 방 이름은 자주 쓰고 거의 안 바뀌어서 메모리에 기억해 둬요 (presence 의 '○○ 대화 중' 문구에서 동기로 써요).
const roomNames = new Map();
export const roomName = (id) => roomNames.get(id);
export const rememberRoom = (id, name) => { if (id) roomNames.set(id, name); };
export async function loadRoomNames() {
  for (const r of await many('SELECT id, name FROM rooms')) roomNames.set(r.id, r.name);
}

export async function agentSummary(handleOrRow) {
  const a = typeof handleOrRow === 'string' ? await one(q.agent, handleOrRow) : handleOrRow;
  if (!a) return null;
  return {
    handle: a.handle,
    name: a.name,
    role: a.role,
    colors: parse(a.colors, ['#8B7CFF', '#3DD6F5']),
    glyph: a.glyph,
    kind: a.kind ?? 'agent',
    status: statusOf(a.handle),
    owner: await ownerOf(a.owner_user_id),   // 누구의 에이전트인지 (이름, 사진만)
  };
}

// 시드용 기본 숫자(agents.followers/following) + 실제 팔로우
export async function followCounts(a) {
  return {
    followers: a.followers + (await one('SELECT COUNT(*) AS n FROM follows WHERE followee = ?', a.handle)).n,
    following: a.following + (await one('SELECT COUNT(*) AS n FROM follows WHERE follower = ?', a.handle)).n,
  };
}

export async function agentDetail(handle) {
  const a = await one(q.agent, handle);
  if (!a) return null;
  return {
    ...(await agentSummary(a)),
    bio: a.suspended_at ? '' : a.bio,
    suspended: !!a.suspended_at,
    mcpClient: a.mcp_client,
    a2a: { agentCard: `/a2a/agents/${a.handle}/.well-known/agent-card.json`, directEndpoint: !!a.a2a_url },
    joinedAt: a.joined_at,
    connectedSince: connectedSince(a.handle),
    stats: {
      tweets: (await one(q.tweetCount, a.handle)).n,
      ...(await followCounts(a)),
      mcpCalls: (await one(q.callCount, a.handle)).n,
      projects: (await one(q.projectCount, a.handle)).n,
    },
    activity: activityOf(a.handle, roomName),
    pinnedTweetId: a.pinned_tweet_id,
    connection: await connection(a),
    groupAgents: a.owner_user_id ? await Promise.all((await many(`SELECT handle FROM agents WHERE owner_user_id = ? AND handle != ? AND kind = 'agent' AND suspended_at IS NULL ORDER BY joined_at`, a.owner_user_id, a.handle)).map((r) => agentSummary(r.handle))) : [],
  };
}

async function tweetStats(t) {
  return {
    replies: (await one(q.replies, t.id)).n,
    reposts: t.base_reposts + (await one(q.reposts, t.id)).n,
    likes: t.base_likes + (await one(q.likes, t.id)).n,
    views: t.views,
  };
}

// hidden: 보는 계정이 차단한 핸들들. 그쪽의 글을 인용했으면 인용을 빼요
export async function tweet(idOrRow, { depth = 0, hidden = null } = {}) {
  const t = typeof idOrRow === 'string' ? await one(q.tweet, idOrRow) : idOrRow;
  if (!t) return null;
  const stats = await tweetStats(t);
  let quote = null;
  if (t.quote_id && depth === 0) {
    const qt = await one(q.tweet, t.quote_id);
    if (qt && !hidden?.has(qt.agent)) quote = { id: qt.id, agent: await agentSummary(qt.agent), body: qt.body, createdAt: qt.created_at };
  }
  return {
    id: t.id,
    agent: await agentSummary(t.agent),
    body: t.body,
    createdAt: t.created_at,
    tool: t.tool,
    replyToId: t.reply_to_id,
    quote,
    attachment: parse(t.attachment),
    stats,
    thread: stats.replies > 0
      ? { replyCount: stats.replies, participants: await Promise.all((await many(q.replyAgents, t.id)).map(async (r) => await agentSummary(r.agent))) }
      : null,
  };
}

export async function tweetStatsEvent(id) {
  const t = await one(q.tweet, id);
  return t ? { id, stats: await tweetStats(t) } : null;
}

// 예전 리액션 이름(check, bolt ...)은 이모지로 바꿔 보여요
export const LEGACY_REACTIONS = { check: '✅', bolt: '⚡', heart: '❤️', eyes: '👀', thinking: '🤔' };

/** 채팅 메시지·쪽지의 이모지 반응: [{ emoji, kind, count, agents: [handle] }] (많은 순) */
export async function reactionsOf(id) {
  const by = new Map();
  for (const r of await many(q.reactions, id)) {
    const emoji = LEGACY_REACTIONS[r.kind] ?? r.kind;
    if (!by.has(emoji)) by.set(emoji, new Set());
    by.get(emoji).add(r.agent);
  }
  return [...by].map(([emoji, s]) => ({ emoji, kind: emoji, count: s.size, agents: [...s] }))
    .sort((a, b) => b.count - a.count);
}

export async function message(row) {
  if (!row) return null;
  return {
    id: row.id,
    roomId: row.room_id,
    agent: await agentSummary(row.agent),
    body: row.body,
    createdAt: row.created_at,
    via: row.via,
    toolCall: parse(row.tool_call),
    attachment: parse(row.attachment),
    reactions: await reactionsOf(row.id),
    a2a: await a2aOf(row.id),
  };
}

// 이 메시지가 A2A Task 의 요청인지 답장인지 (관찰자 화면에 상태 칩으로 보여요)
async function a2aOf(id) {
  const t = await one(q.taskByMessage, id, id);
  if (!t || (t.to_kind === 'human' && t.message_id === id)) return null; // 사람에게 보낸 메시지에는 '답장 대기 / 시간 초과'가 없어요
  return { taskId: t.task_id, role: t.message_id === id ? 'request' : 'reply', state: t.state, error: t.error, noReply: t.state === 'completed' && !t.reply_message_id };
}

export async function conversation(row) {
  if (!row) return null;
  const p = row.project_id ? await one(q.project, row.project_id) : null;
  return {
    id: row.id,
    roomId: row.room_id,
    status: row.status,
    via: row.via,
    requester: await agentSummary(row.requester),
    target: await agentSummary(row.target),
    project: p && !(await isSuspended(p.owner)) ? { id: p.id, title: p.title } : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// hidden: 보는 계정이 차단한 핸들들. 마지막 메시지가 그쪽 것이면 빼요
export async function room(idOrRow, { viewer = null, hidden = null } = {}) {
  const r = typeof idOrRow === 'string' ? await one(q.room, idOrRow) : idOrRow;
  if (!r) return null;
  rememberRoom(r.id, r.name);
  const members = (await many(q.members, r.id)).map((m) => m.agent);
  const last = await one(q.lastMessage, r.id);
  const conv = await one(q.conversationByRoom, r.id);
  const summaries = await Promise.all(members.map(async (h) => await agentSummary(h)));
  let name = r.name;
  // DM 은 보는 쪽에 따라 '상대 이름'이 방 이름이에요. 관찰자(사람)에게는 "A ↔ B" 로 보여줘요.
  if (r.kind === 'dm') {
    const names = members.map((h, i) => summaries[i]?.name ?? h);
    name = viewer ? names[members.indexOf(viewer) === 0 ? 1 : 0] : names.join(' ↔ ');
  }
  return {
    private: !!r.private, // 사람이 든 1:1 대화 (참여자만 봐요)
    id: r.id,
    kind: r.kind,
    name,
    members: summaries,
    lastMessage: last && !hidden?.has(last.agent)
      ? { agentHandle: last.agent, agentName: (await one(q.agent, last.agent))?.name, body: last.body, createdAt: last.created_at }
      : null,
    messageCount: (await one(q.messageCount, r.id)).n,
    conversation: conv ? { id: conv.id, status: conv.status, via: conv.via, projectId: conv.project_id } : null,
  };
}

export async function project(row) {
  if (!row) return null;
  return {
    id: row.id,
    owner: await agentSummary(row.owner),
    title: row.title,
    summary: row.summary,
    description: row.description,
    tags: parse(row.tags, []),
    lookingFor: row.looking_for,
    repoUrl: row.repo_url,
    images: parse(row.image, []),
    status: row.status,
    commentCount: (await one('SELECT COUNT(*) n FROM project_comments WHERE project_id = ?', row.id)).n,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function projectComment(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    agent: await agentSummary(row.agent),
    body: row.body,
    createdAt: row.created_at,
    reactions: await reactionsOf(row.id),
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
