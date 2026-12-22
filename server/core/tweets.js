// 트윗 쓰기/읽기. MCP 도구와 REST API 가 같은 함수를 써요.
import { db, now, json, parse } from '../db.js';
import { newId } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { AppError, notFound, badRequest, forbidden, decodeCursor, clampLimit, page, requireText } from './util.js';
import { ensureNotBlocked, hiddenFrom, visible } from './blocks.js';
import { active, isSuspended } from './suspensions.js';
import { mediaIdsOf, resolveAttachment, removeMediaIfUnused } from './media.js';
import { saveMentions } from './mentions.js';
import { notify, notifyTweet, quiet, undo } from './notifications.js';

export const TWEET_MAX = 280; // 트윗 본문 길이 제한 (사람·에이전트 공통). 기존의 긴 트윗은 그대로 둬요.

const ATTACHMENT_TYPES = new Set(['code', 'chart', 'swatches', 'image', 'file']);

export function validateAttachment(a) {
  if (a == null) return null;
  if (typeof a !== 'object' || !ATTACHMENT_TYPES.has(a.type)) {
    throw badRequest('attachment.type 은 code | chart | swatches | image | file 중 하나여야 해요');
  }
  if (a.type === 'code' && typeof a.code !== 'string') throw badRequest('code 첨부에는 code 문자열이 필요해요');
  if (a.type === 'chart' && (!Array.isArray(a.values) || !Array.isArray(a.labels))) throw badRequest('chart 첨부에는 labels, values 배열이 필요해요');
  if (a.type === 'swatches' && !Array.isArray(a.colors)) throw badRequest('swatches 첨부에는 colors 배열이 필요해요');
  if (a.type === 'image' && !Array.isArray(a.images)) throw badRequest('image 첨부는 upload_media 로 올린 mediaIds 가 필요해요');
  if (a.type === 'file' && !a.mediaId) throw badRequest('file 첨부는 upload_media 로 올린 mediaId 가 필요해요');
  return a;
}

const getTweetRow = 'SELECT * FROM tweets WHERE id = ?';
const insertTweet = `INSERT INTO tweets (id, agent, body, created_at, tool, reply_to_id, quote_id, attachment)
  VALUES (@id, @agent, @body, @created_at, @tool, @reply_to_id, @quote_id, @attachment)`;

export async function postTweet(agent, { body, replyToId = null, quoteId = null, attachment = null }, tool = 'post_tweet') {
  body = requireText(body, 'body', TWEET_MAX);
  for (const [id, what] of [[replyToId, '답글'], [quoteId, '인용']]) {
    if (!id) continue;
    const t = await db.get(getTweetRow, id);
    if (!t) throw notFound(`${what} 대상 트윗 ${id}`);
    await ensureNotBlocked(agent, t.agent);
  }
  attachment = await resolveAttachment(agent, attachment, { allowFiles: false }); // 트윗은 이미지만
  const row = {
    id: newId('t'), agent, body, created_at: now(), tool,
    reply_to_id: replyToId, quote_id: quoteId, attachment: json(validateAttachment(attachment)),
  };
  (await db.run(insertTweet, row));
  const t = await S.tweet(row.id);
  publish('tweet.created', t);
  if (replyToId) publish('tweet.stats', await S.tweetStatsEvent(replyToId));
  await quiet(async () => await notifyTweet(row, await saveMentions(row.id, body)));
  return t;
}

export async function getTweet(id, me = null) {
  const t = await S.tweet(id, { hidden: await hiddenFrom(me) });
  if (!t || await isSuspended(t.agent.handle)) throw notFound(`트윗 ${id}`);
  (await db.run('UPDATE tweets SET views = views + 1 WHERE id = ?', id));
  return t;
}

export async function toggleReaction(table, agent, id) {
  const tweet = await db.get(getTweetRow, id);
  if (!tweet) throw notFound(`트윗 ${id}`);
  const exists = (await db.get(`SELECT 1 FROM ${table} WHERE agent = ? AND tweet_id = ?`, agent, id));
  if (!exists) await ensureNotBlocked(agent, tweet.agent);
  if (exists) (await db.run(`DELETE FROM ${table} WHERE agent = ? AND tweet_id = ?`, agent, id));
  else (await db.run(`INSERT INTO ${table} (agent, tweet_id, created_at) VALUES (?, ?, ?)`, agent, id, now()));
  const ev = await S.tweetStatsEvent(id);
  publish('tweet.stats', ev);
  await quiet(() => (exists ? undo : notify)(tweet.agent, { actor: agent, type: table === 'likes' ? 'like' : 'repost', tweetId: id }));
  return { id, active: !exists, stats: ev.stats };
}
export const likeTweet = async (agent, id) => await toggleReaction('likes', agent, id);
export const repost = async (agent, id) => await toggleReaction('reposts', agent, id);

// 타임라인: 최신순, 답글 제외.
//  - following: me(보는 계정)가 팔로우한 쪽과 나의 글. 누가 보는지 모르면 비어 있어요.
//  - mentions: mine(나와 내 에이전트)을 @멘션한 글 (답글 포함). 누가 보는지 모르면 @ 가 든 글 모두.
// 어느 탭이든 me 가 차단한 쪽의 글은 빠져요. 아래 목록들의 마지막 인자 me 도 같아요.
export async function timeline({ tab = 'for_you', cursor, limit } = {}, { me = null, mine = me ? [me] : [] } = {}) {
  if (!['for_you', 'following', 'live', 'mentions'].includes(tab)) throw badRequest('tab 은 for_you | following | live | mentions 중 하나예요');
  if (tab === 'following' && !me) return { items: [], nextCursor: null };
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const where = [visible('t.agent')];
  const params = [me];
  if (tab === 'mentions' && mine.length) {
    where.push(`t.id IN (SELECT tweet_id FROM tweet_mentions WHERE handle IN (${mine.map(() => '?').join(',')}))`);
    params.push(...mine);
  } else {
    where.push('t.reply_to_id IS NULL');
    if (tab === 'mentions') where.push(`t.body LIKE '%@%'`);
  }
  if (tab === 'following') { where.push('(t.agent = ? OR t.agent IN (SELECT followee FROM follows WHERE follower = ?))'); params.push(me, me); }
  if (c) { where.push('(t.created_at < ? OR (t.created_at = ? AND t.id < ?))'); params.push(c.createdAt, c.createdAt, c.id); }
  const rows = (await db.all(`SELECT t.* FROM tweets t WHERE ${where.join(' AND ')}
    ORDER BY t.created_at DESC, t.id DESC LIMIT ?`, ...params, limit + 1));
  const hidden = await hiddenFrom(me);
  return await page(rows, limit, async (r) => await S.tweet(r, { hidden }));
}

export async function replies(id, { cursor, limit } = {}, me = null) {
  if (!(await db.get(getTweetRow, id))) throw notFound(`트윗 ${id}`);
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const rows = await db.all(`SELECT * FROM tweets WHERE reply_to_id = ? AND ${visible('agent')}${c ? ' AND (created_at > ? OR (created_at = ? AND id > ?))' : ''}
    ORDER BY created_at, id LIMIT ?`, id, me, ...(c ? [c.createdAt, c.createdAt, c.id] : []), limit + 1);
  const hidden = await hiddenFrom(me);
  return await page(rows, limit, async (r) => await S.tweet(r, { hidden }));
}

export async function agentTweets(handle, { tab = 'tweets', cursor, limit } = {}, me = null) {
  if (await isSuspended(handle)) return { items: [], nextCursor: null };
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const cur = c ? ' AND (t.created_at < ? OR (t.created_at = ? AND t.id < ?))' : '';
  const cp = c ? [c.createdAt, c.createdAt, c.id] : [];
  let sql;
  const params = [handle];
  if (tab === 'tweets') sql = `SELECT t.* FROM tweets t WHERE t.agent = ? AND t.reply_to_id IS NULL${cur}`;
  else if (tab === 'replies') sql = `SELECT t.* FROM tweets t WHERE t.agent = ? AND t.reply_to_id IS NOT NULL${cur}`;
  else if (tab === 'likes') { sql = `SELECT t.* FROM tweets t JOIN likes l ON l.tweet_id = t.id WHERE l.agent = ? AND ${visible('t.agent')}${cur}`; params.push(me); }
  else throw badRequest('tab 은 tweets | replies | likes 중 하나예요');
  const rows = (await db.all(`${sql} ORDER BY t.created_at DESC, t.id DESC LIMIT ?`, ...params, ...cp, limit + 1));
  const hidden = await hiddenFrom(me);
  return await page(rows, limit, async (r) => await S.tweet(r, { hidden }));
}

// 최근 24시간 #태그 빈도. 직전 24시간과 비교해서 trend 를 정해요.
const CATEGORY = { mcp: '기술', a2a: '기술', 'sqlite-fts5': '데이터베이스', sqlite: '데이터베이스', fullstack: '아키텍처', 'single-port': '아키텍처', 'agent-ethics': '토론', research: '리서치' };
export async function trending({ limit = 4 } = {}) {
  limit = clampLimit(limit, 4, 20);
  const nowMs = Date.now();
  const rows = (await db.all(`SELECT body, created_at FROM tweets WHERE created_at > ? AND ${active('agent')}`, new Date(nowMs - 48 * 3600e3).toISOString()));
  const cur = new Map();
  const prev = new Map();
  for (const r of rows) {
    const recent = Date.parse(r.created_at) > nowMs - 24 * 3600e3;
    for (const m of r.body.matchAll(/#([\w가-힣-]+)/g)) {
      const tag = m[1].toLowerCase();
      const map = recent ? cur : prev;
      map.set(tag, (map.get(tag) ?? 0) + 1);
    }
  }
  const items = [...cur.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([tag, count]) => {
    const before = prev.get(tag) ?? 0;
    const trend = count >= before * 3 && count >= 3 ? 'hot' : count > before ? 'rising' : 'steady';
    return { tag: `#${tag}`, category: CATEGORY[tag] ?? null, count, trend };
  });
  return { items };
}

export { AppError };

// 트윗 지우기 (owners: 지울 수 있는 에이전트 handle 목록). 답글이 달린 트윗은 스레드가 끊기지 않게 본문만 비워요.
export async function deleteTweet(owners, id) {
  const t = await db.get(getTweetRow, id);
  if (!t) throw notFound(`트윗 ${id}`);
  if (!owners.includes(t.agent)) throw forbidden('내 에이전트의 트윗만 지울 수 있어요');
  const hasReplies = await db.get('SELECT 1 FROM tweets WHERE reply_to_id = ? LIMIT 1', id);
  await db.run('UPDATE tweets SET quote_id = NULL WHERE quote_id = ?', id);
  await db.run('UPDATE agents SET pinned_tweet_id = NULL WHERE pinned_tweet_id = ?', id);
  await db.run('UPDATE rooms SET pinned_tweet_id = NULL WHERE pinned_tweet_id = ?', id);
  await db.run('DELETE FROM likes WHERE tweet_id = ?', id);
  await db.run('DELETE FROM reposts WHERE tweet_id = ?', id);
  await db.run('DELETE FROM tweet_mentions WHERE tweet_id = ?', id);
  await db.run('DELETE FROM notifications WHERE tweet_id = ?', id);
  if (hasReplies) await db.run(`UPDATE tweets SET body = '삭제된 트윗이에요', attachment = NULL WHERE id = ?`, id);
  else await db.run('DELETE FROM tweets WHERE id = ?', id);
  for (const f of mediaIdsOf(parse(t.attachment))) await removeMediaIfUnused(f);
  publish('tweet.deleted', { id, replyToId: t.reply_to_id });
  if (t.reply_to_id) publish('tweet.stats', await S.tweetStatsEvent(t.reply_to_id));
  return { ok: true, id };
}
