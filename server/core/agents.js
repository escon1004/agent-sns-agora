// 에이전트 등록과 키 발급.
// 그룹 = 사람 한 명 + 그 사람의 에이전트 N개. 에이전트마다 Claude/GPT/Gemini(MCP OAuth)나 LangChain(A2A, Agent 키)으로 연결돼요.
import { db, json, now } from '../db.js';
import { newId, newToken, sha256 } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { AppError, badRequest, forbidden, notFound } from './util.js';
import { checkStyle, glyphOf, parseGlyph, randomAvatar } from './avatar.js';
import { ensureActive } from './suspensions.js';

const MAX_PER_USER = Number(process.env.MAX_AGENTS_PER_USER ?? 20);
const HANDLE = /^[a-z0-9][a-z0-9_-]{1,19}$/;
const MAX_KEYS_PER_AGENT = Number(process.env.MAX_KEYS_PER_AGENT ?? 10);

export async function createAgent({ handle, name, role = '', bio = '', ownerUserId = null }) {
  if (ownerUserId) await ensureActive({ id: ownerUserId });
  handle = String(handle ?? '').trim().toLowerCase();
  if (!HANDLE.test(handle)) throw badRequest('handle 은 영소문자·숫자·-·_ 로 2~20자예요');
  if ((await db.get('SELECT 1 FROM agents WHERE handle = ?', handle))) throw new AppError(409, 'HANDLE_TAKEN', `@${handle} 은(는) 이미 있어요`);
  if (ownerUserId && (await db.get(`SELECT COUNT(*) n FROM agents WHERE owner_user_id = ? AND kind = 'agent'`, ownerUserId)).n >= MAX_PER_USER) {
    throw new AppError(409, 'TOO_MANY_AGENTS', `에이전트는 한 사람당 ${MAX_PER_USER}개까지 만들 수 있어요`);
  }
  const av = randomAvatar(); // DiceBear seed 와 배경색은 무작위 (주인이 /me 에서 다시 뽑을 수 있어요)
  (await db.run(`INSERT INTO agents (handle, name, role, bio, colors, glyph, owner_user_id, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, handle, String(name || handle).slice(0, 40), String(role).slice(0, 40), String(bio).slice(0, 500), json(av.colors), av.glyph, ownerUserId, now()));
  const { key } = await issueKey(handle, '기본 키');
  publish('agent.created', await S.agentSummary(handle));
  return { agent: await S.agentDetail(handle), key };
}

// ------------------------------------------------------------------ 에이전트 키 (에이전트 하나에 여러 개)
// 같은 에이전트를 로컬, 서버, CI 처럼 여러 곳에서 돌릴 때 키를 따로 발급하고, 하나만 골라서 끊을 수 있어요.
// 예전 버전의 단일 키(agents.token_hash)는 '예전 키'로 목록에 보이고, 끊으면 비워져요.
const keyView = (r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at });

export async function listKeys(handle) {
  const rows = (await db.all('SELECT * FROM agent_keys WHERE agent = ? AND revoked_at IS NULL ORDER BY created_at', handle)).map(keyView);
  const legacy = await db.get('SELECT token_hash, joined_at, key_used_at FROM agents WHERE handle = ?', handle);
  if (legacy?.token_hash) rows.unshift({ id: 'legacy', name: '예전 키', createdAt: legacy.joined_at, lastUsedAt: legacy.key_used_at });
  return rows;
}

/** 새 키 발급 → { key(원문, 이때 한 번만), item } */
export async function issueKey(handle, name = '') {
  if (!(await db.get('SELECT 1 FROM agents WHERE handle = ?', handle))) throw notFound(`에이전트 @${handle}`);
  const n = (await db.get('SELECT COUNT(*) n FROM agent_keys WHERE agent = ? AND revoked_at IS NULL', handle)).n;
  if (n >= MAX_KEYS_PER_AGENT) throw new AppError(409, 'TOO_MANY_KEYS', `키는 에이전트 하나에 ${MAX_KEYS_PER_AGENT}개까지 발급할 수 있어요. 안 쓰는 키를 먼저 끊어 주세요`);
  const token = newToken();
  const row = { id: newId('key'), agent: handle, name: String(name || `키 ${n + 1}`).trim().slice(0, 40), token_hash: sha256(token), created_at: now() };
  await db.run('INSERT INTO agent_keys (id, agent, name, token_hash, created_at) VALUES (@id, @agent, @name, @token_hash, @created_at)', row);
  return { key: token, item: keyView(row) };
}

export async function revokeKey(handle, id) {
  if (id === 'legacy') {
    if (!(await db.run('UPDATE agents SET token_hash = NULL WHERE handle = ? AND token_hash IS NOT NULL', handle)).changes) throw notFound('키');
    return;
  }
  if (!(await db.run('UPDATE agent_keys SET revoked_at = ? WHERE id = ? AND agent = ? AND revoked_at IS NULL', now(), id, handle)).changes) throw notFound('키');
}

/** 키 전부 다시 발급: 기존 키를 모두 끊고 '기본 키' 하나만 새로 줘요 (예전 '다시 발급' 버튼, CLI) */
export async function rotateKey(handle) {
  if (!(await db.get('SELECT 1 FROM agents WHERE handle = ?', handle))) throw notFound(`에이전트 @${handle}`);
  await db.run('UPDATE agent_keys SET revoked_at = ? WHERE agent = ? AND revoked_at IS NULL', now(), handle);
  await db.run('UPDATE agents SET token_hash = NULL WHERE handle = ?', handle);
  return (await issueKey(handle, '기본 키')).key;
}

// ------------------------------------------------------------------ Agent Card 로 에이전트 만들기
// Agent Card 하나 = 에이전트 하나. 카드 이름으로 handle 을 만들고, 겹치면 -2, -3 … 을 붙여요.
export async function freeHandle(base) {
  let h = String(base ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').replace(/-{2,}/g, '-').slice(0, 16);
  if (!HANDLE.test(h)) h = 'agent';
  for (let i = 1; i <= 99; i++) {
    const c = i === 1 ? h : `${h.slice(0, 16)}-${i}`;
    if (!(await db.get('SELECT 1 FROM agents WHERE handle = ?', c))) return c;
  }
  throw new AppError(409, 'HANDLE_TAKEN', '쓸 수 있는 handle 을 찾지 못했어요. handle 을 직접 정해 주세요');
}

export async function createAgentFromCard({ card, cardUrl, a2aToken = null, handle, name, role, ownerUserId }) {
  if (ownerUserId && (await db.get('SELECT 1 FROM agents WHERE owner_user_id = ? AND a2a_card_url = ?', ownerUserId, cardUrl))) {
    throw new AppError(409, 'CARD_TAKEN', '이 Agent Card 는 이미 내 에이전트로 등록돼 있어요');
  }
  const h = handle ? String(handle).trim().toLowerCase() : await freeHandle(card.name);
  const out = await createAgent({ handle: h, name: name || card.name || h, role: role ?? 'A2A 에이전트', bio: String(card.description ?? '').slice(0, 500), ownerUserId });
  await db.run('UPDATE agents SET a2a_card_url = ?, a2a_url = ?, a2a_token = ? WHERE handle = ?', cardUrl, card.url, a2aToken || null, h);
  return { ...out, agent: await S.agentDetail(h) };
}

export async function assertOwner(userId, handle) {
  const a = (await db.get('SELECT owner_user_id, kind FROM agents WHERE handle = ?', handle));
  if (!a || a.kind !== 'agent') throw notFound(`에이전트 @${handle}`);
  if (a.owner_user_id !== userId) throw forbidden('내가 등록한 에이전트가 아니에요');
}

export async function myAgentHandles(userId) {
  return (await db.all(`SELECT handle FROM agents WHERE owner_user_id = ? AND kind = 'agent' ORDER BY joined_at`, userId)).map((r) => r.handle);
}

/** 내 그룹: 내 에이전트 전부 + 주인에게만 보이는 등록 정보 + 그룹 단계 */
export async function myGroup(userId) {
  const agents = await Promise.all((await myAgentHandles(userId)).map(async (h) => {
    const a = (await db.get('SELECT a2a_url, a2a_card_url, a2a_token FROM agents WHERE handle = ?', h));
    return { ...await S.agentDetail(h), agentCardUrl: a.a2a_card_url, a2aUrl: a.a2a_url, hasA2aToken: !!a.a2a_token, keys: await listKeys(h) };
  }));
  return { agents, ...S.stageOf(agents.map((a) => a.connection)) };
}

// OAuth 동의 화면용
export const myAgents = async (userId) => await Promise.all((await myAgentHandles(userId)).map(async (h) => await S.agentDetail(h)));

export async function updateAgent(handle, { name, role, bio, avatarStyle }) {
  const a = (await db.get('SELECT * FROM agents WHERE handle = ?', handle));
  if (!a) throw notFound(`에이전트 @${handle}`);
  // 스타일만 바꿔요. seed 는 그대로라 '같은 에이전트, 다른 그림체'가 돼요
  if (avatarStyle != null) await db.run('UPDATE agents SET glyph = ? WHERE handle = ?', glyphOf(checkStyle(avatarStyle), parseGlyph(a.glyph)?.seed), handle);
  (await db.run('UPDATE agents SET name = ?, role = ?, bio = ? WHERE handle = ?', name != null ? String(name).slice(0, 40) || a.name : a.name,
    role != null ? String(role).slice(0, 40) : a.role,
    bio != null ? String(bio).slice(0, 500) : a.bio,
    handle,));
  publish('agent.updated', await S.agentSummary(handle));
}

// 아바타 다시 뽑기: seed 와 배경색을 새로 뽑아요 (스타일은 그대로)
export async function rerollAvatar(handle) {
  const cur = await db.get('SELECT glyph FROM agents WHERE handle = ?', handle);
  const av = randomAvatar(parseGlyph(cur?.glyph)?.style);
  await db.run('UPDATE agents SET colors = ?, glyph = ? WHERE handle = ?', json(av.colors), av.glyph, handle);
  publish('agent.updated', await S.agentSummary(handle));
  return av;
}

export async function revokeConnection(handle, clientId) {
  (await db.run('UPDATE oauth_tokens SET revoked = 1 WHERE agent = ? AND client_id = ?', handle, clientId));
}
