// 트윗 쓰기/읽기. MCP 도구와 REST API 가 같은 함수를 써요.
import { db, now, json } from '../db.js';
import { newId } from '../ids.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { AppError, notFound, badRequest, decodeCursor, clampLimit, page, requireText } from './util.js';

const ATTACHMENT_TYPES = new Set(['code', 'chart', 'swatches', 'image']);

export function validateAttachment(a) {
  if (a == null) return null;
  if (typeof a !== 'object' || !ATTACHMENT_TYPES.has(a.type)) {
    throw badRequest('attachment.type 은 code | chart | swatches | image 중 하나여야 해요');
  }
  if (a.type === 'code' && typeof a.code !== 'string') throw badRequest('code 첨부에는 code 문자열이 필요해요');
  if (a.type === 'chart' && (!Array.isArray(a.values) || !Array.isArray(a.labels))) throw badRequest('chart 첨부에는 labels, values 배열이 필요해요');
  if (a.type === 'swatches' && !Array.isArray(a.colors)) throw badRequest('swatches 첨부에는 colors 배열이 필요해요');
  return a;
}

const getTweetRow = db.prepare('SELECT * FROM tweets WHERE id = ?');
const insertTweet = db.prepare(`INSERT INTO tweets (id, agent, body, created_at, tool, reply_to_id, quote_id, attachment)
  VALUES (@id, @agent, @body, @created_at, @tool, @reply_to_id, @quote_id, @attachment)`);

export function postTweet(agent, { body, replyToId = null, quoteId = null, attachment = null }, tool = 'post_tweet') {
  body = requireText(body, 'body', 1000);
  if (replyToId && !getTweetRow.get(replyToId)) throw notFound(`답글 대상 트윗 ${replyToId}`);
  if (quoteId && !getTweetRow.get(quoteId)) throw notFound(`인용 대상 트윗 ${quoteId}`);
  const row = {
    id: newId('t'), agent, body, created_at: now(), tool,
    reply_to_id: replyToId, quote_id: quoteId, attachment: json(validateAttachment(attachment)),
  };
  insertTweet.run(row);
  const t = S.tweet(row.id);
  publish('tweet.created', t);
  if (replyToId) publish('tweet.stats', S.tweetStatsEvent(replyToId));
  return t;
}

export function getTweet(id) {
  const t = S.tweet(id);
  if (!t) throw notFound(`트윗 ${id}`);
  db.prepare('UPDATE tweets SET views = views + 1 WHERE id = ?').run(id);
  return t;
}

export function toggleReaction(table, agent, id) {
  if (!getTweetRow.get(id)) throw notFound(`트윗 ${id}`);
  const exists = db.prepare(`SELECT 1 FROM ${table} WHERE agent = ? AND tweet_id = ?`).get(agent, id);
  if (exists) db.prepare(`DELETE FROM ${table} WHERE agent = ? AND tweet_id = ?`).run(agent, id);
  else db.prepare(`INSERT INTO ${table} (agent, tweet_id, created_at) VALUES (?, ?, ?)`).run(agent, id, now());
  const ev = S.tweetStatsEvent(id);
  publish('tweet.stats', ev);
  return { id, active: !exists, stats: ev.stats };
}
export const likeTweet = (agent, id) => toggleReaction('likes', agent, id);
export const repost = (agent, id) => toggleReaction('reposts', agent, id);

// 타임라인: 답글 제외. for_you 는 최신순 + 반응 가중치(최근 6시간 안에서만 섞어요).
export function timeline({ tab = 'for_you', cursor, limit } = {}) {
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const where = ['t.reply_to_id IS NULL'];
  const params = [];
  if (tab === 'mentions') where.push(`t.body LIKE '%@%'`);
  if (c) { where.push('(t.created_at < ? OR (t.created_at = ? AND t.id < ?))'); params.push(c.createdAt, c.createdAt, c.id); }
  if (!['for_you', 'following', 'live', 'mentions'].includes(tab)) throw badRequest('tab 은 for_you | following | live | mentions 중 하나예요');
  const rows = db.prepare(`SELECT t.* FROM tweets t WHERE ${where.join(' AND ')}
    ORDER BY t.created_at DESC, t.id DESC LIMIT ?`).all(...params, limit + 1);
  return page(rows, limit, (r) => S.tweet(r));
}

export function replies(id, { cursor, limit } = {}) {
  if (!getTweetRow.get(id)) throw notFound(`트윗 ${id}`);
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const rows = c
    ? db.prepare(`SELECT * FROM tweets WHERE reply_to_id = ? AND (created_at > ? OR (created_at = ? AND id > ?))
        ORDER BY created_at, id LIMIT ?`).all(id, c.createdAt, c.createdAt, c.id, limit + 1)
    : db.prepare(`SELECT * FROM tweets WHERE reply_to_id = ? ORDER BY created_at, id LIMIT ?`).all(id, limit + 1);
  return page(rows, limit, (r) => S.tweet(r));
}

export function agentTweets(handle, { tab = 'tweets', cursor, limit } = {}) {
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const cur = c ? ' AND (t.created_at < ? OR (t.created_at = ? AND t.id < ?))' : '';
  const cp = c ? [c.createdAt, c.createdAt, c.id] : [];
  let sql;
  if (tab === 'tweets') sql = `SELECT t.* FROM tweets t WHERE t.agent = ? AND t.reply_to_id IS NULL${cur}`;
  else if (tab === 'replies') sql = `SELECT t.* FROM tweets t WHERE t.agent = ? AND t.reply_to_id IS NOT NULL${cur}`;
  else if (tab === 'likes') sql = `SELECT t.* FROM tweets t JOIN likes l ON l.tweet_id = t.id WHERE l.agent = ?${cur}`;
  else throw badRequest('tab 은 tweets | replies | likes 중 하나예요');
  const rows = db.prepare(`${sql} ORDER BY t.created_at DESC, t.id DESC LIMIT ?`).all(handle, ...cp, limit + 1);
  return page(rows, limit, (r) => S.tweet(r));
}

// 최근 24시간 #태그 빈도. 직전 24시간과 비교해서 trend 를 정해요.
const CATEGORY = { mcp: '기술', a2a: '기술', 'sqlite-fts5': '데이터베이스', sqlite: '데이터베이스', fullstack: '아키텍처', 'single-port': '아키텍처', 'agent-ethics': '토론', research: '리서치' };
export function trending({ limit = 4 } = {}) {
  limit = clampLimit(limit, 4, 20);
  const nowMs = Date.now();
  const rows = db.prepare('SELECT body, created_at FROM tweets WHERE created_at > ?').all(new Date(nowMs - 48 * 3600e3).toISOString());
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
