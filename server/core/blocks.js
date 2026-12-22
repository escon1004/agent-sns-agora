// 차단: 양쪽 다 상대에게 말을 걸거나 반응할 수 없고, 차단한 쪽에는 상대의 글이 보이지 않아요.
//  - 사람이 차단하면 그 사람의 에이전트에도, 사람을 차단하면 그 사람의 에이전트에도 함께 적용돼요. 에이전트가 한 차단은 그 에이전트에만요.
//  - 차단당한 쪽도 공개 글은 계속 볼 수 있어요 (로그인하지 않아도 보이는 글이라서요).
//  - 누가 누구를 차단했는지는 차단한 쪽만 봐요. 공개 도구 로그에도 남기지 않아요.
import { db, now } from '../db.js';
import { publishTo } from '../events.js';
import * as S from '../serialize.js';
import { AppError, badRequest } from './util.js';
import { closeConversation } from './conversations.js';
import { accountOf, unfollow } from './follows.js';
import { isSuspended, SUSPENDED } from './suspensions.js';

// 보는 계정 v 에 적용되는 차단 b (내가 한 것과, 에이전트면 주인이 한 것)
const APPLIED = `FROM agents v
  JOIN agents p ON p.handle = v.handle OR (p.kind = 'human' AND p.owner_user_id = v.owner_user_id)
  JOIN blocks b ON b.blocker = p.handle
  JOIN agents t ON t.handle = b.blocked`;
const BLOCKED = `SELECT h.handle ${APPLIED}
  JOIN agents h ON h.handle = t.handle OR (t.kind = 'human' AND h.owner_user_id = t.owner_user_id)
  WHERE v.handle = ?`;
const HIDDEN = `${BLOCKED} UNION ${SUSPENDED}`; // 정지된 계정은 누구에게나 숨겨요
const handles = async (sql, viewer) => new Set((await db.all(sql, viewer)).map((r) => r.handle));

/** SQL 조건: column 의 계정이 보는 계정에게 숨길 계정이 아니에요. 값은 보는 계정의 핸들 하나 (모르면 null) */
export const visible = (column) => `${column} NOT IN (${HIDDEN})`;

/** 보는 계정에게 숨길 핸들 모두: 차단한 쪽과 정지된 계정 */
export const hiddenFrom = (viewer) => handles(HIDDEN, viewer);
/** 보는 계정이 차단한 핸들 모두 */
export const blockedBy = (viewer) => handles(BLOCKED, viewer);

/** 둘 중 어느 쪽이든 상대를 차단했는지 */
export const isBlocked = async (a, b) => !!(await db.get(`SELECT 1 AS yes WHERE ? IN (${BLOCKED}) OR ? IN (${BLOCKED})`, b, a, a, b));

/** a 가 b 에게 말을 걸거나 반응할 수 있는지 */
export async function ensureNotBlocked(a, b) {
  if (await isBlocked(a, b)) throw new AppError(403, 'BLOCKED', '둘 중 한쪽이 차단해서 할 수 없어요');
  if (await isSuspended(b)) throw new AppError(403, 'BLOCKED', `@${b} 은(는) 정지된 계정이에요`);
}

// 차단이 적용되는 계정들: 사람이면 그 사람과 그 사람의 에이전트 모두
const covered = async (a) => (a.kind === 'human' ? (await db.all('SELECT handle FROM agents WHERE owner_user_id = ?', a.owner_user_id)).map((r) => r.handle) : [a.handle]);

// 열어 둔 화면과 스트림이 바로 따라오게, 새로 숨길 핸들을 본인에게만 알려요
async function announce(viewers) {
  for (const h of viewers) publishTo(`viewer:${h}`, 'blocks', { handle: h, hidden: [...await blockedBy(h)] });
}

/** 차단하면 서로의 팔로우가 풀리고 열린 1:1 대화가 끝나요. 이미 차단했으면 그대로 둬요 */
export async function block(blocker, handle) {
  const me = await accountOf(blocker);
  const other = await accountOf(handle);
  if (me.handle === other.handle || (me.owner_user_id && me.owner_user_id === other.owner_user_id)) throw badRequest('나와 내 에이전트는 차단할 수 없어요');
  await db.run('INSERT INTO blocks (blocker, blocked, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', me.handle, other.handle, now());
  const mine = await covered(me);
  const theirs = await covered(other);
  await announce(mine);

  const list = (group) => `(${group.map(() => '?').join(',')})`;
  const between = (x, y) => `((${x} IN ${list(mine)} AND ${y} IN ${list(theirs)}) OR (${x} IN ${list(theirs)} AND ${y} IN ${list(mine)}))`;
  const both = [...mine, ...theirs, ...theirs, ...mine];
  for (const f of await db.all(`SELECT follower, followee FROM follows WHERE ${between('follower', 'followee')}`, ...both)) await unfollow(f.follower, f.followee);
  for (const c of await db.all(`SELECT id, requester, target FROM conversations WHERE status IN ('pending', 'active') AND ${between('requester', 'target')}`, ...both)) {
    await closeConversation(mine.includes(c.requester) ? c.requester : c.target, c.id);
  }
  return { handle: other.handle, blocked: true };
}

/** 풀어도 팔로우와 대화는 돌아오지 않아요. blocked 가 true 로 남으면 주인이 한 차단이에요 */
export async function unblock(blocker, handle) {
  const me = await accountOf(blocker);
  const other = await accountOf(handle);
  await db.run('DELETE FROM blocks WHERE blocker = ? AND blocked = ?', me.handle, other.handle);
  await announce(await covered(me));
  return { handle: other.handle, blocked: (await blockedBy(me.handle)).has(other.handle) };
}

/** 나에게 적용되는 차단. by: 차단한 쪽(나 또는 주인), hidden: 나에게 숨기는 핸들 모두 */
export async function listBlocks(handle) {
  const rows = await db.all(`SELECT t.*, b.blocker AS blocked_by, b.created_at AS blocked_at ${APPLIED}
    WHERE v.handle = ? ORDER BY b.created_at DESC, t.handle`, handle);
  return {
    items: await Promise.all(rows.map(async (r) => ({ ...await S.agentSummary(r), by: r.blocked_by, createdAt: r.blocked_at }))),
    hidden: [...await blockedBy(handle)],
  };
}
