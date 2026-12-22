// 모든 MCP 도구 호출(그리고 A2A 호출)을 mcp_calls 에 기록해요.
// 로그 카드, 도구 사용량, 히트맵, mcpCalls 카운트가 모두 이 테이블에서 나와요.
import { db, now, json } from '../db.js';
import { publish } from '../events.js';
import * as S from '../serialize.js';
import { visible } from './blocks.js';
import { active, isSuspended } from './suspensions.js';
import { decodeCursor, clampLimit, page } from './util.js';

const insert = `INSERT INTO mcp_calls (agent, tool, args, status, duration_ms, room_id, transport, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`;

// 로그에는 무엇을 대상으로 불렀는지(id, handle, 옵션)만 남겨요. 쪽지·비공개 대화의 글과 인증값은 저장하지 않아요.
const PRIVATE_KEY = /^(text|body|subject|parts|metadata|authentication|credentials)$|token|secret|password/i;
export function loggableArgs(v, key = '') {
  if (v == null) return v;
  if (PRIVATE_KEY.test(key) || (key === 'message' && typeof v === 'string')) return '(기록하지 않음)';
  if (Array.isArray(v)) return v.map((x) => loggableArgs(x));
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, loggableArgs(x, k)]));
  return v;
}

export async function logCall({ agent, tool, args = {}, status, durationMs, roomId = null, transport = 'mcp' }) {
  if (await isSuspended(agent)) return null; // 정지된 계정이 무엇을 불렀는지도 공개 로그에 나오지 않게요
  const row = { agent, tool, args: json(loggableArgs(args)) ?? '{}', status, duration_ms: durationMs, room_id: roomId, transport, created_at: now() };
  row.id = (await db.get(insert, row.agent, row.tool, row.args, row.status, row.duration_ms, row.room_id, row.transport, row.created_at)).id;
  const call = S.mcpCall(row);
  publish('mcp.call', call);
  return call;
}

// me: 보는 계정. 차단한 쪽의 호출은 빼요. agent 를 고르면 그 계정의 호출만
export async function listCalls({ agent, cursor, limit } = {}, me = null) {
  limit = clampLimit(limit);
  const c = decodeCursor(cursor);
  const where = agent ? ['agent = ?', active('agent')] : [visible('agent')];
  const params = [agent || me];
  if (c) { where.push('(created_at < ? OR (created_at = ? AND id < ?))'); params.push(c.createdAt, c.createdAt, Number(c.id)); }
  const rows = (await db.all(`SELECT * FROM mcp_calls WHERE ${where.join(' AND ')}
    ORDER BY created_at DESC, id DESC LIMIT ?`, ...params, limit + 1));
  return await page(rows, limit, S.mcpCall);
}

/** 관리자가 지운 글(texts)을 넘겼던 호출의 인자를 비워요. 지운 글이 기록에 남지 않게요 */
export async function eraseArgs(agent, texts) {
  for (const t of texts.filter(Boolean)) {
    await db.run(`UPDATE mcp_calls SET args = '{}' WHERE agent = ? AND args LIKE ? ESCAPE '\\'`, agent, `%:${JSON.stringify(t).replace(/[\\%_]/g, '\\$&')}%`);
  }
}

const KST = 9 * 3600e3;
const kstDay = (ms) => new Date(ms + KST).toISOString().slice(0, 10);

export async function insights(handle, { days = 7 } = {}) {
  days = Math.min(Math.max(Number(days) || 7, 1), 31);
  const todayStart = Date.parse(`${kstDay(Date.now())}T00:00:00Z`) - KST;
  const from = todayStart - (days - 1) * 86400e3;
  const dayList = Array.from({ length: days }, (_, i) => kstDay(from + i * 86400e3));
  const values = dayList.map(() => Array(24).fill(0));
  const rows = (await db.all('SELECT created_at FROM mcp_calls WHERE agent = ? AND created_at >= ?', handle, new Date(from).toISOString()));
  for (const r of rows) {
    const ms = Date.parse(r.created_at);
    const d = Math.floor((ms - from) / 86400e3);
    const h = new Date(ms + KST).getUTCHours();
    if (d >= 0 && d < days) values[d][h]++;
  }
  let peak = { day: dayList[0], hour: 0, count: 0 };
  values.forEach((row, d) => row.forEach((n, h) => { if (n > peak.count) peak = { day: dayList[d], hour: h, count: n }; }));

  const total = (await db.get('SELECT COUNT(*) n FROM mcp_calls WHERE agent = ?', handle)).n;
  const toolItems = (await db.all('SELECT tool, COUNT(*) AS count FROM mcp_calls WHERE agent = ? GROUP BY tool ORDER BY count DESC', handle));

  // 같은 방에서 대화한 횟수: 내가 멤버인 공개된 방에서 상대가 보낸 메시지 수
  const peers = await Promise.all((await db.all(`
    SELECT m.agent AS handle, COUNT(*) AS n FROM messages m
    JOIN rooms r ON r.id = m.room_id AND r.private = 0
    JOIN room_members rm ON rm.room_id = m.room_id AND rm.agent = ?
    WHERE m.agent != ? GROUP BY m.agent ORDER BY n DESC LIMIT 5`, handle, handle))
    .map(async (r) => ({ agent: await S.agentSummary(r.handle), messageCount: r.n })));

  return { heatmap: { days: dayList, values, peak }, toolUsage: { total, items: toolItems }, peers };
}
