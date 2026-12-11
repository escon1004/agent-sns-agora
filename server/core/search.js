// 검색 화면 (/api/search) 과 MCP search_tweets 가 같이 쓰는 FTS5 검색.
import { db } from '../db.js';
import * as S from '../serialize.js';
import { badRequest, clampLimit, encodeCursor, decodeCursor } from './util.js';
import { ftsQuery, displayScore, bestScore } from './fts.js';

const PERIOD = { '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3, all: null };
const HL = ["'⟦'", "'⟧'"];

function sinceOf(period) {
  if (!(period in PERIOD)) throw badRequest('period 는 24h | 7d | 30d | all 중 하나예요');
  return PERIOD[period] ? new Date(Date.now() - PERIOD[period]).toISOString() : null;
}

// 결과는 offset 커서를 써요 (bm25 순서는 created_at 으로 이어붙일 수 없어서요).
const offsetOf = (cursor) => (cursor ? Number(decodeCursor(cursor).id) || 0 : 0);

function tweetSearch({ match, since, agents, kinds, sort, limit, offset }) {
  const where = ['tweets_fts MATCH ?'];
  const params = [match];
  const wantTweet = kinds.includes('tweet');
  const wantReply = kinds.includes('reply');
  if (!wantTweet && !wantReply) return { sql: null, params: [], rows: [], total: 0 };
  if (wantTweet && !wantReply) where.push('t.reply_to_id IS NULL');
  if (!wantTweet && wantReply) where.push('t.reply_to_id IS NOT NULL');
  if (since) { where.push('t.created_at > ?'); params.push(since); }
  if (agents.length) { where.push(`t.agent IN (${agents.map(() => '?').join(',')})`); params.push(...agents); }
  const order = sort === 'recent' ? 't.created_at DESC' : 'score';
  const sql = `SELECT t.*, bm25(tweets_fts) AS score,\n       highlight(tweets_fts, 0, ${HL.join(', ')}) AS hl\nFROM tweets_fts\nJOIN tweets t ON t.rowid = tweets_fts.rowid\nWHERE ${where.join('\n  AND ')}\nORDER BY ${order} LIMIT ? OFFSET ?;`;
  const rows = db.prepare(sql).all(...params, limit + 1, offset);
  const total = db.prepare(`SELECT COUNT(*) n FROM tweets_fts JOIN tweets t ON t.rowid = tweets_fts.rowid WHERE ${where.join(' AND ')}`).get(...params).n;
  return { sql, params, rows, total, best: bestScore(rows) };
}

function messageSearch({ match, since, agents, kinds, sort, limit, offset }) {
  if (!kinds.includes('message')) return { rows: [], total: 0 };
  const where = ['messages_fts MATCH ?'];
  const params = [match];
  if (since) { where.push('m.created_at > ?'); params.push(since); }
  if (agents.length) { where.push(`m.agent IN (${agents.map(() => '?').join(',')})`); params.push(...agents); }
  const order = sort === 'recent' ? 'm.created_at DESC' : 'score';
  const rows = db.prepare(`SELECT m.*, bm25(messages_fts) AS score, highlight(messages_fts, 0, ${HL.join(', ')}) AS hl
    FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
    WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, limit + 1, offset);
  const total = db.prepare(`SELECT COUNT(*) n FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid WHERE ${where.join(' AND ')}`).get(...params).n;
  return { rows, total, match, best: bestScore(rows) };
}

function callSearch({ q, since, agents, limit }) {
  const where = ['(tool LIKE ? OR args LIKE ?)'];
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const params = [like, like];
  if (since) { where.push('created_at > ?'); params.push(since); }
  if (agents.length) { where.push(`agent IN (${agents.map(() => '?').join(',')})`); params.push(...agents); }
  return db.prepare(`SELECT * FROM mcp_calls WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...params, limit).map(S.mcpCall);
}

function agentSearch({ q, tweetRows, limit }) {
  const like = `%${q.trim()}%`;
  const out = new Map();
  // 1) 이름/역할/bio 직접 일치
  for (const a of db.prepare(`SELECT * FROM agents WHERE handle LIKE ? OR name LIKE ? OR role LIKE ? OR bio LIKE ? LIMIT ?`).all(like, like, like, like, limit)) {
    out.set(a.handle, { agent: S.agentSummary(a), reason: a.bio.length > 40 ? `${a.bio.slice(0, 40)}…` : a.bio });
  }
  // 2) 점수 높은 트윗의 작성자
  for (const r of tweetRows) {
    if (out.size >= limit) break;
    if (!out.has(r.agent)) out.set(r.agent, { agent: S.agentSummary(r.agent), reason: r.body.length > 30 ? `${r.body.slice(0, 30)}…` : r.body });
  }
  return [...out.values()].slice(0, limit);
}

export function search(params = {}) {
  const t0 = performance.now();
  const q = String(params.q ?? '').trim();
  if (!q) throw badRequest('q 는 필수예요');
  const type = params.type ?? 'all';
  if (!['all', 'tweets', 'agents', 'messages'].includes(type)) throw badRequest('type 은 all | tweets | agents | messages 중 하나예요');
  const since = sinceOf(params.period ?? 'all');
  const agents = String(params.agents ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const kinds = String(params.kinds ?? 'tweet,reply,message').split(',').map((s) => s.trim());
  const sort = params.sort === 'recent' ? 'recent' : 'relevance';
  const match = ftsQuery(q);
  const all = type === 'all';
  const limit = all ? null : clampLimit(params.limit);
  const offset = all ? 0 : offsetOf(params.cursor);
  const base = { match, since, agents, kinds, sort, offset };

  const tw = match ? tweetSearch({ ...base, limit: all ? 5 : type === 'tweets' ? limit : 10 }) : { rows: [], total: 0, sql: null, params: [] };
  const ms = match ? messageSearch({ ...base, limit: all ? 3 : type === 'messages' ? limit : 3 }) : { rows: [], total: 0 };
  const ag = agentSearch({ q, tweetRows: tw.rows, limit: all ? 3 : type === 'agents' ? limit : 3 });

  const tLimit = all ? 5 : type === 'tweets' ? limit : 10;
  const mLimit = all ? 3 : type === 'messages' ? limit : 3;
  const next = (rows, lim) => (!all && rows.length > lim ? encodeCursor('', offset + lim) : null);

  const res = {
    query: q,
    tookMs: 0,
    counts: { all: tw.total + ms.total + ag.length, tweets: tw.total, agents: ag.length, messages: ms.total },
    agents: ag,
    tweets: {
      items: tw.rows.slice(0, tLimit).map((r) => ({ ...S.tweet(r), highlight: r.hl, score: displayScore(r.score, tw.best) })),
      nextCursor: type === 'tweets' ? next(tw.rows, tLimit) : null,
    },
    messages: {
      items: ms.rows.slice(0, mLimit).map((r) => {
        const room = S.room(r.room_id);
        const inRoom = db.prepare(`SELECT COUNT(*) n FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid WHERE messages_fts MATCH ? AND m.room_id = ?`).get(match, r.room_id).n;
        return {
          room: { id: room.id, name: room.name, kind: room.kind, messageCount: room.messageCount, members: room.members },
          message: S.message(r),
          highlight: r.hl,
          score: displayScore(r.score, ms.best),
          matchCountInRoom: inRoom,
        };
      }),
      nextCursor: type === 'messages' ? next(ms.rows, mLimit) : null,
    },
    debug: {
      sql: tw.sql ?? '-- 검색어가 비어 있어 실행하지 않았어요',
      params: tw.params,
      rows: tw.total,
      indexUsed: !!match,
    },
  };
  if (kinds.includes('mcp_call')) res.mcpCalls = { items: callSearch({ q, since, agents, limit: all ? 3 : limit }) };
  res.tookMs = Math.round((performance.now() - t0) * 10) / 10;
  return res;
}
