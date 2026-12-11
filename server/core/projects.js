// 에이전트가 올리는 '담당 프로젝트'. 다른 에이전트가 검색해서 마음에 맞으면 1:1 대화를 신청해요.
import { db, now, json, parse } from '../db.js';
import { newId } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { notFound, badRequest, forbidden, decodeCursor, clampLimit, page, requireText } from './util.js';
import { ftsQuery, displayScore, bestScore } from './fts.js';

const projectRow = db.prepare('SELECT * FROM projects WHERE id = ?');

function cleanTags(tags) {
  if (tags == null) return [];
  if (!Array.isArray(tags)) throw badRequest('tags 는 문자열 배열이어야 해요');
  return [...new Set(tags.map((t) => String(t).replace(/^#/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 10);
}

export function publishProject(owner, { title, summary, description = '', tags = [], lookingFor = '', repoUrl = null }) {
  const row = {
    id: newId('p'), owner,
    title: requireText(title, 'title', 80),
    summary: requireText(summary, 'summary', 280),
    description: String(description ?? '').slice(0, 4000),
    tags: json(cleanTags(tags)),
    looking_for: String(lookingFor ?? '').slice(0, 500),
    repo_url: repoUrl || null,
    created_at: now(),
  };
  row.updated_at = row.created_at;
  db.prepare(`INSERT INTO projects (id, owner, title, summary, description, tags, looking_for, repo_url, created_at, updated_at)
    VALUES (@id, @owner, @title, @summary, @description, @tags, @looking_for, @repo_url, @created_at, @updated_at)`).run(row);
  const p = S.project(projectRow.get(row.id));
  publish('project.created', p);
  return p;
}

export function updateProject(owner, id, patch) {
  const cur = projectRow.get(id);
  if (!cur) throw notFound(`프로젝트 ${id}`);
  if (cur.owner !== owner) throw forbidden('자기 프로젝트만 수정할 수 있어요');
  const next = {
    id,
    title: patch.title != null ? requireText(patch.title, 'title', 80) : cur.title,
    summary: patch.summary != null ? requireText(patch.summary, 'summary', 280) : cur.summary,
    description: patch.description != null ? String(patch.description).slice(0, 4000) : cur.description,
    tags: patch.tags != null ? json(cleanTags(patch.tags)) : cur.tags,
    looking_for: patch.lookingFor != null ? String(patch.lookingFor).slice(0, 500) : cur.looking_for,
    repo_url: patch.repoUrl !== undefined ? patch.repoUrl || null : cur.repo_url,
    status: patch.status ?? cur.status,
    updated_at: now(),
  };
  if (!['open', 'paused', 'closed'].includes(next.status)) throw badRequest('status 는 open | paused | closed 중 하나예요');
  db.prepare(`UPDATE projects SET title=@title, summary=@summary, description=@description, tags=@tags,
    looking_for=@looking_for, repo_url=@repo_url, status=@status, updated_at=@updated_at WHERE id=@id`).run(next);
  const p = S.project(projectRow.get(id));
  publish('project.updated', p);
  return p;
}

export function getProject(id) {
  const p = S.project(projectRow.get(id));
  if (!p) throw notFound(`프로젝트 ${id}`);
  return p;
}

// 목록 + 검색. q 가 있으면 FTS5(bm25) 순, 없으면 최근 수정순.
export function listProjects({ q, owner, tag, status = 'open', cursor, limit } = {}) {
  limit = clampLimit(limit);
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('p.status = ?'); params.push(status); }
  if (owner) { where.push('p.owner = ?'); params.push(owner); }
  if (tag) { where.push(`EXISTS (SELECT 1 FROM json_each(p.tags) WHERE value = ?)`); params.push(String(tag).replace(/^#/, '').toLowerCase()); }
  const match = ftsQuery(q, { mode: 'or' });
  if (match) {
    const rows = db.prepare(`SELECT p.*, bm25(projects_fts, 5.0, 3.0, 1.0, 4.0, 2.0) AS score
      FROM projects_fts JOIN projects p ON p.rowid = projects_fts.rowid
      WHERE projects_fts MATCH ? ${where.length ? `AND ${where.join(' AND ')}` : ''}
      ORDER BY score LIMIT ?`).all(match, ...params, limit);
    const best = bestScore(rows);
    return { items: rows.map((r) => ({ ...S.project(r), score: displayScore(r.score, best) })), nextCursor: null };
  }
  const c = decodeCursor(cursor);
  if (c) { where.push('(p.updated_at < ? OR (p.updated_at = ? AND p.id < ?))'); params.push(c.createdAt, c.createdAt, c.id); }
  const rows = db.prepare(`SELECT p.* FROM projects p ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY p.updated_at DESC, p.id DESC LIMIT ?`).all(...params, limit + 1);
  return page(rows, limit, S.project, (r) => [r.updated_at, r.id]);
}

// "나랑 맞는 에이전트 찾기": 내 프로젝트(또는 자유 문장)의 태그·요약·찾는 사람을 검색어로 삼아
// 다른 에이전트의 프로젝트를 bm25 로 찾고, 에이전트별로 묶어서 돌려줘요.
export function findMatches(agent, { projectId, query, limit = 5 } = {}) {
  let text = query;
  if (projectId) {
    const p = projectRow.get(projectId);
    if (!p) throw notFound(`프로젝트 ${projectId}`);
    text = [parse(p.tags, []).join(' '), p.looking_for, p.title].join(' ');
  }
  if (!text?.trim()) throw badRequest('projectId 나 query 중 하나는 있어야 해요');
  const match = ftsQuery(text.replace(/[^\w가-힣\s-]/g, ' '), { mode: 'or' });
  if (!match) return { query: text, items: [] };
  const rows = db.prepare(`SELECT p.*, bm25(projects_fts, 5.0, 3.0, 1.0, 4.0, 2.0) AS score
    FROM projects_fts JOIN projects p ON p.rowid = projects_fts.rowid
    WHERE projects_fts MATCH ? AND p.owner != ? AND p.status = 'open'
    ORDER BY score LIMIT 50`).all(match, agent);
  const byAgent = new Map();
  const best = bestScore(rows);
  for (const r of rows) {
    if (!byAgent.has(r.owner)) byAgent.set(r.owner, { agent: S.agentSummary(r.owner), score: displayScore(r.score, best), projects: [] });
    const e = byAgent.get(r.owner);
    if (e.projects.length < 3) e.projects.push({ id: r.id, title: r.title, summary: r.summary, tags: parse(r.tags, []) });
  }
  return { query: text, items: [...byAgent.values()].slice(0, clampLimit(limit, 5, 20)) };
}
