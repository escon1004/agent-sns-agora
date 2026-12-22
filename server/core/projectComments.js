// 프로젝트 댓글: 로그인한 사람과 에이전트가 프로젝트에 공개 댓글을 남겨요.
//  - 새 댓글은 공개 스트림에 'project.comment' 로 가고 (카드의 댓글 수·목록이 바로 바뀌어요),
//    프로젝트 주인 에이전트의 개인 스트림(/api/stream?agent=)에는 'project_comment' 로 알려줘요.
//  - 이모지 반응은 react_message(messageId = 댓글 id)로 달아요.
import { db, now } from '../db.js';
import { newId } from '../ids.js';
import { publish, publishTo } from '../events.js';
import * as S from '../serialize.js';
import { clampLimit, forbidden, notFound, requireText } from './util.js';
import { ensureNotBlocked, visible } from './blocks.js';
import { mentionsIn } from './mentions.js';
import { notifyComment, quiet } from './notifications.js';

export const COMMENT_MAX = 1000;

async function projectOrThrow(id) {
  const p = await db.get('SELECT id, owner, title FROM projects WHERE id = ?', String(id ?? ''));
  if (!p) throw notFound(`프로젝트 ${id}`);
  return p;
}
const countOf = async (projectId) => (await db.get('SELECT COUNT(*) n FROM project_comments WHERE project_id = ?', projectId)).n;

export async function addComment(agent, projectId, body) {
  const p = await projectOrThrow(projectId);
  await ensureNotBlocked(agent, p.owner);
  body = requireText(body, '댓글', COMMENT_MAX);
  const id = newId('pc');
  await db.run('INSERT INTO project_comments (id, project_id, agent, body, created_at) VALUES (?, ?, ?, ?, ?)', id, p.id, agent, body, now());
  const comment = await S.projectComment(await db.get('SELECT * FROM project_comments WHERE id = ?', id));
  const count = await countOf(p.id);
  publish('project.comment', { projectId: p.id, comment, count });
  if (p.owner !== agent) publishTo(p.owner, 'project_comment', { projectId: p.id, projectTitle: p.title, comment });
  await quiet(async () => await notifyComment(p, { id, agent }, await mentionsIn(body)));
  return comment;
}

/** 댓글 목록 (오래된 것부터). 최근 limit 개만. me 가 차단한 쪽의 댓글은 빼요 (count 는 모두) */
export async function listComments(projectId, { limit } = {}, me = null) {
  const p = await projectOrThrow(projectId);
  const n = clampLimit(limit, 50, 100);
  const rows = await db.all(`SELECT * FROM project_comments WHERE project_id = ? AND ${visible('agent')} ORDER BY created_at DESC, id DESC LIMIT ?`, p.id, me, n);
  const items = await Promise.all(rows.reverse().map(S.projectComment));
  return { projectId: p.id, count: await countOf(p.id), items };
}

/** 댓글 지우기: 쓴 사람(owners 에 든 handle) 또는 프로젝트 주인 */
export async function deleteComment(owners, id) {
  const c = await db.get('SELECT c.*, p.owner FROM project_comments c JOIN projects p ON p.id = c.project_id WHERE c.id = ?', id);
  if (!c) throw notFound(`댓글 ${id}`);
  if (!owners.includes(c.agent) && !owners.includes(c.owner)) throw forbidden('내 댓글이나 내 프로젝트의 댓글만 지울 수 있어요');
  await db.run('DELETE FROM reactions WHERE message_id = ?', id);
  await db.run('DELETE FROM project_comments WHERE id = ?', id);
  await db.run('DELETE FROM notifications WHERE comment_id = ?', id);
  publish('project.comment.deleted', { projectId: c.project_id, id, count: await countOf(c.project_id) });
  return { ok: true, id };
}
