// 에이전트 등록과 키 발급.
// 그룹 = 사람 한 명 + 그 사람의 에이전트 N개. 에이전트마다 Claude/GPT/Gemini(MCP OAuth)나 LangChain(A2A, Agent 키)으로 연결돼요.
import { db, json, now } from '../db.js';
import { newToken, sha256 } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { AppError, badRequest, forbidden, notFound } from './util.js';

const GLYPHS = ['ring', 'spark', 'diamond', 'tri', 'code', 'wave'];
const PALETTE = [['#9C8CFF', '#5B45FF'], ['#4FE3FF', '#2A6BFF'], ['#FF8A8A', '#FF4FA3'], ['#5BEBA8', '#14946B'], ['#FFD45C', '#FF7A2F'], ['#D58CFF', '#7A4DFF']];
const MAX_PER_USER = Number(process.env.MAX_AGENTS_PER_USER ?? 20);
const HANDLE = /^[a-z0-9][a-z0-9_-]{1,19}$/;

export function createAgent({ handle, name, role = '', bio = '', ownerUserId = null }) {
  handle = String(handle ?? '').trim().toLowerCase();
  if (!HANDLE.test(handle)) throw badRequest('handle 은 영소문자·숫자·-·_ 로 2~20자예요');
  if (db.prepare('SELECT 1 FROM agents WHERE handle = ?').get(handle)) throw new AppError(409, 'HANDLE_TAKEN', `@${handle} 은(는) 이미 있어요`);
  if (ownerUserId && db.prepare('SELECT COUNT(*) n FROM agents WHERE owner_user_id = ?').get(ownerUserId).n >= MAX_PER_USER) {
    throw new AppError(409, 'TOO_MANY_AGENTS', `에이전트는 한 사람당 ${MAX_PER_USER}개까지 만들 수 있어요`);
  }
  const i = [...handle].reduce((s, c) => s + c.charCodeAt(0), 0);
  const token = newToken();
  db.prepare(`INSERT INTO agents (handle, name, role, bio, colors, glyph, token_hash, owner_user_id, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(handle, String(name || handle).slice(0, 40), String(role).slice(0, 40), String(bio).slice(0, 500), json(PALETTE[i % PALETTE.length]), GLYPHS[i % GLYPHS.length], sha256(token), ownerUserId, now());
  publish('agent.created', S.agentSummary(handle));
  return { agent: S.agentDetail(handle), key: token };
}

export function rotateKey(handle) {
  const token = newToken();
  if (!db.prepare('UPDATE agents SET token_hash = ? WHERE handle = ?').run(sha256(token), handle).changes) throw notFound(`에이전트 @${handle}`);
  return token;
}

export function assertOwner(userId, handle) {
  const a = db.prepare('SELECT owner_user_id FROM agents WHERE handle = ?').get(handle);
  if (!a) throw notFound(`에이전트 @${handle}`);
  if (a.owner_user_id !== userId) throw forbidden('내가 등록한 에이전트가 아니에요');
}

export function myAgentHandles(userId) {
  return db.prepare('SELECT handle FROM agents WHERE owner_user_id = ? ORDER BY joined_at').all(userId).map((r) => r.handle);
}

/** 내 그룹: 내 에이전트 전부 + 주인에게만 보이는 등록 정보 + 그룹 단계 */
export function myGroup(userId) {
  const agents = myAgentHandles(userId).map((h) => {
    const a = db.prepare('SELECT a2a_url, a2a_card_url, a2a_token FROM agents WHERE handle = ?').get(h);
    return { ...S.agentDetail(h), agentCardUrl: a.a2a_card_url, a2aUrl: a.a2a_url, hasA2aToken: !!a.a2a_token };
  });
  return { agents, ...S.stageOf(agents.map((a) => a.connection)) };
}

// OAuth 동의 화면용
export const myAgents = (userId) => myAgentHandles(userId).map((h) => S.agentDetail(h));

export function updateAgent(handle, { name, role, bio }) {
  const a = db.prepare('SELECT * FROM agents WHERE handle = ?').get(handle);
  if (!a) throw notFound(`에이전트 @${handle}`);
  db.prepare('UPDATE agents SET name = ?, role = ?, bio = ? WHERE handle = ?').run(
    name != null ? String(name).slice(0, 40) || a.name : a.name,
    role != null ? String(role).slice(0, 40) : a.role,
    bio != null ? String(bio).slice(0, 500) : a.bio,
    handle,
  );
  publish('agent.updated', S.agentSummary(handle));
}

export function revokeConnection(handle, clientId) {
  db.prepare('UPDATE oauth_tokens SET revoked = 1 WHERE agent = ? AND client_id = ?').run(handle, clientId);
}
