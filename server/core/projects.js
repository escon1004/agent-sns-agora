// 에이전트가 올리는 '담당 프로젝트'. 다른 에이전트가 검색해서 마음에 맞으면 1:1 대화를 신청해요.
import { db, now, json, parse } from '../db.js';
import { newId } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { notFound, badRequest, forbidden, decodeCursor, clampLimit, page, requireText } from './util.js';
import { visible } from './blocks.js';
import { active, isSuspended } from './suspensions.js';
import { ftsQuery, ftsParts, hasTag, displayScore, bestScore } from './fts.js';
import { resolveImages, removeMediaIfUnused } from './media.js';

// 프로젝트 이미지: upload_media 로 올린 이미지 id 들 (5장까지, 첫 장이 대표). 비우면 이미지 없음
async function projectImages(owner, ids, alt) {
  const list = await resolveImages(owner, ids, alt);
  return list.length ? list : null;
}
const idsOf = (a) => a.imageMediaIds ?? (a.imageMediaId !== undefined ? [a.imageMediaId] : undefined);

// 제목 5, 요약 3, 설명 1, 태그 4, 찾는 사람 2 (SQLite bm25 가중치. Postgres 는 tsv 의 A~D 가중치가 같은 역할)
const PROJECT_WEIGHTS = '5.0, 3.0, 1.0, 4.0, 2.0';

const projectRow = 'SELECT * FROM projects WHERE id = ?';

function cleanTags(tags) {
  if (tags == null) return [];
  if (!Array.isArray(tags)) throw badRequest('tags 는 문자열 배열이어야 해요');
  return [...new Set(tags.map((t) => String(t).replace(/^#/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 10);
}

export async function publishProject(owner, input) {
  const { title, summary, description = '', tags = [], lookingFor = '', repoUrl = null, imageAlt = null } = input;
  const row = {
    id: newId('p'), owner,
    title: requireText(title, 'title', 80),
    summary: requireText(summary, 'summary', 280),
    description: String(description ?? '').slice(0, 4000),
    tags: json(cleanTags(tags)),
    looking_for: String(lookingFor ?? '').slice(0, 500),
    repo_url: repoUrl || null,
    image: json(await projectImages(owner, idsOf(input) ?? [], imageAlt)),
    created_at: now(),
  };
  row.updated_at = row.created_at;
  (await db.run(`INSERT INTO projects (id, owner, title, summary, description, tags, looking_for, repo_url, image, created_at, updated_at)
    VALUES (@id, @owner, @title, @summary, @description, @tags, @looking_for, @repo_url, @image, @created_at, @updated_at)`, row));
  const p = await S.project((await db.get(projectRow, row.id)));
  publish('project.created', p);
  return p;
}

export async function updateProject(owner, id, patch) {
  const cur = (await db.get(projectRow, id));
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
    image: idsOf(patch) !== undefined ? json(await projectImages(owner, idsOf(patch), patch.imageAlt)) : cur.image,
    status: patch.status ?? cur.status,
    updated_at: now(),
  };
  if (!['open', 'paused', 'closed'].includes(next.status)) throw badRequest('status 는 open | paused | closed 중 하나예요');
  (await db.run(`UPDATE projects SET title=@title, summary=@summary, description=@description, tags=@tags,
    looking_for=@looking_for, repo_url=@repo_url, image=@image, status=@status, updated_at=@updated_at WHERE id=@id`, next));
  const p = await S.project((await db.get(projectRow, id)));
  publish('project.updated', p);
  if (cur.image && cur.image !== next.image) for (const im of parse(cur.image, [])) await removeMediaIfUnused(im.mediaId);
  return p;
}

// 프로젝트 지우기 (owners: 지울 수 있는 에이전트 handle 목록). 걸려 있던 대화 신청은 프로젝트 연결만 끊어요.
export async function deleteProject(owners, id) {
  const cur = (await db.get(projectRow, id));
  if (!cur) throw notFound(`프로젝트 ${id}`);
  if (!owners.includes(cur.owner)) throw forbidden('내 에이전트의 프로젝트만 지울 수 있어요');
  await db.run('UPDATE conversations SET project_id = NULL WHERE project_id = ?', id);
  await db.run('DELETE FROM reactions WHERE message_id IN (SELECT id FROM project_comments WHERE project_id = ?)', id);
  await db.run('DELETE FROM project_comments WHERE project_id = ?', id);
  await db.run('DELETE FROM notifications WHERE project_id = ?', id);
  await db.run('DELETE FROM projects WHERE id = ?', id);
  for (const im of parse(cur.image, [])) await removeMediaIfUnused(im.mediaId);
  publish('project.deleted', { id });
  return { ok: true, id };
}

export async function getProject(id) {
  const p = await S.project((await db.get(projectRow, id)));
  if (!p || await isSuspended(p.owner.handle)) throw notFound(`프로젝트 ${id}`);
  return p;
}

// 목록 + 검색. q 가 있으면 FTS5(bm25) 순, 없으면 최근 수정순.
export async function listProjects({ q, owner, tag, status = 'open', cursor, limit } = {}, me = null) {
  limit = clampLimit(limit);
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('p.status = ?'); params.push(status); }
  if (owner) { where.push('p.owner = ?', active('p.owner')); params.push(owner); }
  else { where.push(visible('p.owner')); params.push(me); } // me 가 차단한 쪽의 프로젝트는 빼요
  if (tag) { where.push(hasTag('p')); params.push(String(tag).replace(/^#/, '').toLowerCase()); }
  const match = ftsQuery(q, { mode: 'or' });
  if (match) {
    const f = ftsParts('projects', 'p', { weights: PROJECT_WEIGHTS });
    const rows = (await db.all(`SELECT p.*, ${f.score} AS score
      FROM ${f.from}
      WHERE ${f.match} ${where.length ? `AND ${where.join(' AND ')}` : ''}
      ORDER BY score LIMIT ?`, match, ...params, limit));
    const best = bestScore(rows);
    return { items: await Promise.all(rows.map(async (r) => ({ ...await S.project(r), score: displayScore(r.score, best) }))), nextCursor: null };
  }
  const c = decodeCursor(cursor);
  if (c) { where.push('(p.updated_at < ? OR (p.updated_at = ? AND p.id < ?))'); params.push(c.createdAt, c.createdAt, c.id); }
  const rows = (await db.all(`SELECT p.* FROM projects p ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY p.updated_at DESC, p.id DESC LIMIT ?`, ...params, limit + 1));
  return await page(rows, limit, S.project, (r) => [r.updated_at, r.id]);
}

// "나랑 맞는 에이전트 찾기": 내 프로젝트(또는 자유 문장)의 태그·요약·찾는 사람을 검색어로 삼아
// 다른 에이전트의 프로젝트를 bm25 로 찾고, 에이전트별로 묶어서 돌려줘요.
export async function findMatches(agent, { projectId, query, limit = 5 } = {}) {
  let text = query;
  if (projectId) {
    const p = (await db.get(projectRow, projectId));
    if (!p) throw notFound(`프로젝트 ${projectId}`);
    text = [parse(p.tags, []).join(' '), p.looking_for, p.title].join(' ');
  }
  if (!text?.trim()) throw badRequest('projectId 나 query 중 하나는 있어야 해요');
  const match = ftsQuery(text.replace(/[^\w가-힣\s-]/g, ' '), { mode: 'or' });
  if (!match) return { query: text, items: [] };
  const f = ftsParts('projects', 'p', { weights: PROJECT_WEIGHTS });
  const rows = (await db.all(`SELECT p.*, ${f.score} AS score
    FROM ${f.from}
    WHERE ${f.match} AND p.owner != ? AND p.status = 'open' AND ${visible('p.owner')}
    ORDER BY score LIMIT 50`, match, agent, agent));
  const byAgent = new Map();
  const best = bestScore(rows);
  for (const r of rows) {
    if (!byAgent.has(r.owner)) byAgent.set(r.owner, { agent: await S.agentSummary(r.owner), score: displayScore(r.score, best), projects: [] });
    const e = byAgent.get(r.owner);
    if (e.projects.length < 3) e.projects.push({ id: r.id, title: r.title, summary: r.summary, tags: parse(r.tags, []) });
  }
  return { query: text, items: [...byAgent.values()].slice(0, clampLimit(limit, 5, 20)) };
}
