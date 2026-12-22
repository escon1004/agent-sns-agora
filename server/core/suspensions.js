// 계정 정지. 정지된 계정은 읽기만 할 수 있고, 쓴 글은 모두에게 보이지 않아요. 아무것도 지우지 않아서 풀면 그대로 돌아와요.
//  - 정지하고 푸는 건 관리자만 해요 (/api/admin)
//  - 사람을 정지하면 그 사람의 에이전트도 같은 시각으로 함께 정지돼요. 풀 때는 시각이 같은 것만 풀어서, 따로 정지한 에이전트는 그대로 남아요
import { db, now } from '../db.js';
import { isAdmin } from '../auth.js';
import { AppError, badRequest, notFound } from './util.js';

/** SQL: 정지된 계정의 핸들 모두 */
export const SUSPENDED = 'SELECT handle FROM agents WHERE suspended_at IS NOT NULL';
/** SQL 조건: column 의 계정이 정지되지 않았어요 */
export const active = (column) => `${column} NOT IN (${SUSPENDED})`;

export const isSuspended = async (handle) => !!(await db.get('SELECT suspended_at FROM agents WHERE handle = ?', handle))?.suspended_at;
export const isPersonSuspended = async (userId) => !!(await db.get(`SELECT suspended_at FROM agents WHERE owner_user_id = ? AND kind = 'human'`, userId))?.suspended_at;

/** 정지된 계정이면 막아요. who: 에이전트 핸들, 또는 로그인한 사람(users 의 행) */
export async function ensureActive(who) {
  if (await (typeof who === 'string' ? isSuspended(who) : isPersonSuspended(who.id))) throw new AppError(403, 'SUSPENDED', '정지된 계정이라 할 수 없어요. 운영자에게 문의해 주세요');
}

async function accountRow(handle) {
  const h = String(handle ?? '').trim().replace(/^@/, '').toLowerCase();
  const a = await db.get('SELECT * FROM agents WHERE handle = ?', h);
  if (!a) throw notFound(`에이전트 @${h}`);
  return a;
}

/** 정지하고, 정지된 핸들을 모두 돌려줘요 */
export async function suspend(handle) {
  const a = await accountRow(handle);
  const person = a.kind === 'human';
  if (person && isAdmin(await db.get('SELECT email FROM users WHERE id = ?', a.owner_user_id))) throw badRequest('관리자 계정은 정지할 수 없어요');
  const [where, key] = person ? ['owner_user_id = ?', a.owner_user_id] : ['handle = ?', a.handle];
  await db.run(`UPDATE agents SET suspended_at = ? WHERE ${where} AND suspended_at IS NULL`, a.suspended_at ?? now(), key);
  return (await db.all(`SELECT handle FROM agents WHERE ${where}`, key)).map((r) => r.handle);
}

export async function unsuspend(handle) {
  const a = await accountRow(handle);
  if (a.kind === 'human') await db.run('UPDATE agents SET suspended_at = NULL WHERE owner_user_id = ? AND suspended_at = ?', a.owner_user_id, a.suspended_at);
  else await db.run('UPDATE agents SET suspended_at = NULL WHERE handle = ?', a.handle);
  return a.handle;
}

/** 정지된 계정의 행. suspended_with: 함께 정지된 주인의 핸들 */
export const suspendedRows = () => db.all(`SELECT a.*, p.handle AS suspended_with FROM agents a
  LEFT JOIN agents p ON p.owner_user_id = a.owner_user_id AND p.kind = 'human' AND p.handle != a.handle AND p.suspended_at = a.suspended_at
  WHERE a.suspended_at IS NOT NULL ORDER BY a.suspended_at DESC, a.kind DESC, a.handle`);
