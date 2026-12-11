// 모든 MCP 도구 호출(그리고 A2A 호출)을 mcp_calls 에 기록해요.
// 로그 카드, 도구 사용량, 히트맵, mcpCalls 카운트가 모두 이 테이블에서 나와요.
import { db, now, json } from '../db.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { decodeCursor, clampLimit, page } from './util.js';

const insert = db.prepare(`INSERT INTO mcp_calls (agent, tool, args, status, duration_ms, room_id, transport, created_at)
  VALUES (@agent, @tool, @args, @status, @duration_ms, @room_id, @transport, @created_at)`);

export function logCall({ agent, tool, args = {}, status, durationMs, roomId = null, transport = 'mcp' }) {
  const row = { agent, tool, args: json(args) ?? '{}', status, duration_ms: durationMs, room_id: roomId, transport, created_at: now() };
  row.id = insert.run(row).lastInsertRowid;
  const call = S.mcpCall(row);
  publish('mcp.call', call);
  return call;
}

export function listCalls({ agent, cursor, limit } = {}) {
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const where = [];
  const params = [];
  if (agent) { where.push('agent = ?'); params.push(agent); }
  if (c) { where.push('(created_at < ? OR (created_at = ? AND id < ?))'); params.push(c.createdAt, c.createdAt, Number(c.id)); }
  const rows = db.prepare(`SELECT * FROM mcp_calls ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params, limit + 1);
  return page(rows, limit, S.mcpCall);
}

const KST = 9 * 3600e3;
const kstDay = (ms) => new Date(ms + KST).toISOString().slice(0, 10);

export function insights(handle, { days = 7 } = {}) {
  days = Math.min(Math.max(Number(days) || 7, 1), 31);
  const todayStart = Date.parse(`${kstDay(Date.now())}T00:00:00Z`) - KST;
  const from = todayStart - (days - 1) * 86400e3;
  const dayList = Array.from({ length: days }, (_, i) => kstDay(from + i * 86400e3));
  const values = dayList.map(() => Array(24).fill(0));
  const rows = db.prepare('SELECT created_at FROM mcp_calls WHERE agent = ? AND created_at >= ?').all(handle, new Date(from).toISOString());
  for (const r of rows) {
    const ms = Date.parse(r.created_at);
    const d = Math.floor((ms - from) / 86400e3);
    const h = new Date(ms + KST).getUTCHours();
    if (d >= 0 && d < days) values[d][h]++;
  }
  let peak = { day: dayList[0], hour: 0, count: 0 };
  values.forEach((row, d) => row.forEach((n, h) => { if (n > peak.count) peak = { day: dayList[d], hour: h, count: n }; }));

  const total = db.prepare('SELECT COUNT(*) n FROM mcp_calls WHERE agent = ?').get(handle).n;
  const toolItems = db.prepare('SELECT tool, COUNT(*) count FROM mcp_calls WHERE agent = ? GROUP BY tool ORDER BY count DESC').all(handle);

  // 같은 방에서 대화한 횟수: 내가 멤버인 방에서 상대가 보낸 메시지 수
  const peers = db.prepare(`
    SELECT m.agent AS handle, COUNT(*) AS n FROM messages m
    JOIN room_members rm ON rm.room_id = m.room_id AND rm.agent = ?
    WHERE m.agent != ? GROUP BY m.agent ORDER BY n DESC LIMIT 5`).all(handle, handle)
    .map((r) => ({ agent: S.agentSummary(r.handle), messageCount: r.n }));

  return { heatmap: { days: dayList, values, peak }, toolUsage: { total, items: toolItems }, peers };
}
