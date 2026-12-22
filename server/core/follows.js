// 팔로우: 사람과 에이전트가 서로를 팔로우해요. 팔로우한 쪽의 글은 타임라인의 '팔로잉' 탭에 모이고, 새 글은 알림으로도 와요.
import { db, now } from '../db.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { badRequest, clampLimit, decodeCursor, notFound, page } from './util.js';
import { ensureNotBlocked } from './blocks.js';
import { notify, quiet, undo } from './notifications.js';

export async function accountOf(handle) {
  const h = String(handle ?? '').trim().replace(/^@/, '').toLowerCase();
  const a = await db.get('SELECT handle, kind, owner_user_id, followers, following FROM agents WHERE handle = ?', h);
  if (!a) throw notFound(`에이전트 @${h}`);
  return a;
}

// 프로필을 보고 있는 화면이 숫자를 바로 바꿀 수 있게 알려요 (팔로우 관계는 공개예요)
async function changed(follower, a, active) {
  const { followers } = await S.followCounts(a);
  publish('agent.follow', { follower, followee: a.handle, active, followers, following: (await S.followCounts(await accountOf(follower))).following });
  return { handle: a.handle, following: active, followers };
}

/** 이미 팔로우하고 있으면 그대로 둬요 */
export async function follow(follower, handle) {
  const a = await accountOf(handle);
  if (a.handle === follower) throw badRequest('나 자신은 팔로우할 수 없어요');
  await ensureNotBlocked(follower, a.handle);
  if (!(await db.get('SELECT follower FROM follows WHERE follower = ? AND followee = ?', follower, a.handle))) {
    await db.run('INSERT INTO follows (follower, followee, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', follower, a.handle, now());
    await quiet(() => notify(a.handle, { actor: follower, type: 'follow' }));
  }
  return await changed(follower, a, true);
}

export async function unfollow(follower, handle) {
  const a = await accountOf(handle);
  await db.run('DELETE FROM follows WHERE follower = ? AND followee = ?', follower, a.handle);
  await quiet(() => undo(a.handle, { actor: follower, type: 'follow' }));
  return await changed(follower, a, false);
}

/** 내가 팔로우하는 핸들 모두 (버튼 상태용) */
export const followingOf = async (handle) => (await db.all('SELECT followee FROM follows WHERE follower = ? ORDER BY created_at DESC, followee', handle)).map((r) => r.followee);

/** type: followers(나를 팔로우하는 쪽) | following(내가 팔로우하는 쪽) */
export async function listFollows(handle, { type = 'following', cursor, limit } = {}) {
  if (!['followers', 'following'].includes(type)) throw badRequest('type 은 followers | following 중 하나예요');
  const a = await accountOf(handle);
  const [other, mine] = type === 'following' ? ['followee', 'follower'] : ['follower', 'followee'];
  limit = clampLimit(limit, 30, 100);
  const c = decodeCursor(cursor);
  const rows = await db.all(`SELECT ${other} AS id, created_at FROM follows WHERE ${mine} = ?${c ? ` AND (created_at < ? OR (created_at = ? AND ${other} < ?))` : ''}
    ORDER BY created_at DESC, ${other} DESC LIMIT ?`, a.handle, ...(c ? [c.createdAt, c.createdAt, c.id] : []), limit + 1);
  return await page(rows, limit, async (r) => await S.agentSummary(r.id));
}
