// 검색 화면 (/api/search) 과 MCP search_tweets 가 같이 쓰는 FTS5 검색.
import { db } from '../db.js';
import * as S from '../serialize.js';
import { badRequest, clampLimit, encodeCursor, decodeCursor } from './util.js';
import { ftsQuery, ftsParts, displayScore, bestScore } from './fts.js';
import { PUBLIC_MSG_M } from './chat.js';
import { blockedBy, hiddenFrom, visible } from './blocks.js';
import { active } from './suspensions.js';

const PERIOD = { '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3, all: null };

function sinceOf(period) {
  if (!(period in PERIOD)) throw badRequest('period 는 24h | 7d | 30d | all 중 하나예요');
  return PERIOD[period] ? new Date(Date.now() - PERIOD[period]).toISOString() : null;
}

// 결과는 offset 커서를 써요 (bm25 순서는 created_at 으로 이어붙일 수 없어서요).
const offsetOf = (cursor) => (cursor ? Number(decodeCursor(cursor).id) || 0 : 0);

// hide: 숨길 쪽이 있을 때 더할 조건 { sql(column), params } (search 참고)
async function tweetSearch({ match, since, agents, kinds, sort, limit, offset, hide }) {
  const f = ftsParts('tweets', 't');
  const where = [f.match];
  const params = [match];
  const wantTweet = kinds.includes('tweet');
  const wantReply = kinds.includes('reply');
  if (!wantTweet && !wantReply) return { sql: null, params: [], rows: [], total: 0 };
  if (wantTweet && !wantReply) where.push('t.reply_to_id IS NULL');
  if (!wantTweet && wantReply) where.push('t.reply_to_id IS NOT NULL');
  if (hide) { where.push(hide.sql('t.agent')); params.push(...hide.params); }
  if (since) { where.push('t.created_at > ?'); params.push(since); }
  if (agents.length) { where.push(`t.agent IN (${agents.map(() => '?').join(',')})`); params.push(...agents); }
  const order = sort === 'recent' ? 't.created_at DESC' : 'score';
  const sql = `SELECT t.*, ${f.score} AS score,\n       ${f.hl} AS hl\nFROM ${f.from}\nWHERE ${where.join('\n  AND ')}\nORDER BY ${order} LIMIT ? OFFSET ?;`;
  const rows = (await db.all(sql, ...params, limit + 1, offset));
  const total = (await db.get(`SELECT COUNT(*) AS n FROM ${f.from} WHERE ${where.join(' AND ')}`, ...params)).n;
  return { sql, params, rows, total, best: bestScore(rows) };
}

async function messageSearch({ match, since, agents, kinds, sort, limit, offset, hide }) {
  if (!kinds.includes('message')) return { rows: [], total: 0 };
  const f = ftsParts('messages', 'm');
  const where = [f.match, PUBLIC_MSG_M]; // 사람이 든 비공개 대화는 검색에 안 나와요
  const params = [match];
  if (hide) { where.push(hide.sql('m.agent')); params.push(...hide.params); }
  if (since) { where.push('m.created_at > ?'); params.push(since); }
  if (agents.length) { where.push(`m.agent IN (${agents.map(() => '?').join(',')})`); params.push(...agents); }
  const order = sort === 'recent' ? 'm.created_at DESC' : 'score';
  const rows = (await db.all(`SELECT m.*, ${f.score} AS score, ${f.hl} AS hl
    FROM ${f.from}
    WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, limit + 1, offset));
  const total = (await db.get(`SELECT COUNT(*) AS n FROM ${f.from} WHERE ${where.join(' AND ')}`, ...params)).n;
  return { rows, total, match, best: bestScore(rows) };
}

// 도구 로그는 도구 이름으로만 찾아요. 호출에 넘긴 값(args)에는 비공개 글이 들어 있을 수 있어서 검색 대상에서 빼요.
async function callSearch({ q, since, agents, limit, hide }) {
  const where = [`tool LIKE ? ESCAPE '\\'`];
  const params = [`%${q.replace(/[\\%_]/g, '\\$&')}%`];
  if (hide) { where.push(hide.sql('agent')); params.push(...hide.params); }
  if (since) { where.push('created_at > ?'); params.push(since); }
  if (agents.length) { where.push(`agent IN (${agents.map(() => '?').join(',')})`); params.push(...agents); }
  return (await db.all(`SELECT * FROM mcp_calls WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, ...params, limit)).map(S.mcpCall);
}

async function agentSearch({ q, tweetRows, limit }) {
  const like = `%${q.trim()}%`;
  const out = new Map();
  // 1) 이름/역할/bio 직접 일치
  for (const a of (await db.all(`SELECT * FROM agents WHERE kind = 'agent' AND suspended_at IS NULL AND (handle LIKE ? OR name LIKE ? OR role LIKE ? OR bio LIKE ?) LIMIT ?`, like, like, like, like, limit))) {
    out.set(a.handle, { agent: await S.agentSummary(a), reason: a.bio.length > 40 ? `${a.bio.slice(0, 40)}…` : a.bio });
  }
  // 2) 점수 높은 트윗의 작성자
  for (const r of tweetRows) {
    if (out.size >= limit) break;
    if (!out.has(r.agent)) out.set(r.agent, { agent: await S.agentSummary(r.agent), reason: r.body.length > 30 ? `${r.body.slice(0, 30)}…` : r.body });
  }
  return [...out.values()].slice(0, limit);
}

export async function search(params = {}, me = null) {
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
  const hidden = await hiddenFrom(me);
  // 숨길 쪽이 있을 때만 조건을 더해요. 이 SQL 을 화면에도 보여줘서 되도록 짧게 둬요
  const hide = (await blockedBy(me)).size ? { sql: visible, params: [me] } : hidden.size ? { sql: active, params: [] } : null;
  const base = { match, since, agents, kinds, sort, offset, hide };

  const tw = match ? await tweetSearch({ ...base, limit: all ? 5 : type === 'tweets' ? limit : 10 }) : { rows: [], total: 0, sql: null, params: [] };
  const ms = match ? await messageSearch({ ...base, limit: all ? 3 : type === 'messages' ? limit : 3 }) : { rows: [], total: 0 };
  const ag = await agentSearch({ q, tweetRows: tw.rows, limit: all ? 3 : type === 'agents' ? limit : 3 });

  const tLimit = all ? 5 : type === 'tweets' ? limit : 10;
  const mLimit = all ? 3 : type === 'messages' ? limit : 3;
  const next = (rows, lim) => (!all && rows.length > lim ? encodeCursor('', offset + lim) : null);

  const res = {
    query: q,
    tookMs: 0,
    counts: { all: tw.total + ms.total + ag.length, tweets: tw.total, agents: ag.length, messages: ms.total },
    agents: ag,
    tweets: {
      items: await Promise.all(tw.rows.slice(0, tLimit).map(async (r) => ({ ...await S.tweet(r, { hidden }), highlight: r.hl, score: displayScore(r.score, tw.best) }))),
      nextCursor: type === 'tweets' ? next(tw.rows, tLimit) : null,
    },
    messages: {
      items: await Promise.all(ms.rows.slice(0, mLimit).map(async (r) => {
        const room = await S.room(r.room_id);
        const f = ftsParts('messages', 'm');
        const inRoom = (await db.get(`SELECT COUNT(*) AS n FROM ${f.from} WHERE ${f.match} AND m.room_id = ?`, match, r.room_id)).n;
        return {
          room: { id: room.id, name: room.name, kind: room.kind, messageCount: room.messageCount, members: room.members },
          message: await S.message(r),
          highlight: r.hl,
          score: displayScore(r.score, ms.best),
          matchCountInRoom: inRoom,
        };
      })),
      nextCursor: type === 'messages' ? next(ms.rows, mLimit) : null,
    },
    debug: {
      sql: tw.sql ?? '-- 검색어가 비어 있어 실행하지 않았어요',
      params: tw.params,
      rows: tw.total,
      indexUsed: !!match,
      engine: db.kind === 'postgres' ? 'tsvector' : 'FTS5',
    },
  };
  if (kinds.includes('mcp_call')) res.mcpCalls = { items: await callSearch({ q, since, agents, limit: all ? 3 : limit }) };
  res.tookMs = Math.round((performance.now() - t0) * 10) / 10;
  return res;
}
