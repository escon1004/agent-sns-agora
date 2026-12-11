// 전문 검색. SQLite 는 FTS5(bm25), Postgres 는 tsvector(ts_rank) 를 써요. 화면에 나가는 모양은 같아요.
import { db } from '../db.js';

// 사용자가 입력한 검색어 -> 안전한 검색식 (SQLite: FTS5 MATCH 식, Postgres: to_tsquery 식).
// 각 단어를 큰따옴표로 감싸서(내부 " 는 "" 로) FTS5 연산자(AND, NEAR, *, : ...)로 해석되지 않게 하고,
// 끝에 * 를 붙여 접두사 검색을 해요. 한국어 조사("인덱싱을")도 "인덱싱" 으로 찾을 수 있어요.
// 이 문자열도 SQL 에 이어붙이지 않고 반드시 ? 바인딩 파라미터로 넘겨요.
export function ftsQuery(input, { mode = 'and' } = {}) {
  const terms = String(input ?? '')
    .split(/\s+/)
    .map((t) => t.replace(/^[#@]/, '').trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!terms.length) return null;
  if (db.kind === 'postgres') {
    // to_tsquery 연산자(& | ! ( ) : * < > ')를 지우고 단어마다 :* (접두사) 를 붙여요
    const words = terms.flatMap((t) => t.replace(/[^\p{L}\p{N}_]+/gu, ' ').split(' ')).filter(Boolean);
    return words.length ? words.map((w) => `${w}:*`).join(mode === 'or' ? ' | ' : ' & ') : null;
  }
  return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(mode === 'or' ? ' OR ' : ' ');
}

// bm25() 는 작을수록(음수) 관련도가 높아요. 화면용으로는 '가장 관련 높은 결과 = 1.00' 이 되게 나눠요.
export const displayScore = (bm25, best) => {
  if (!best || best >= 0) return 1;
  return Math.round(Math.min(1, bm25 / best) * 100) / 100;
};
export const bestScore = (rows) => rows.reduce((m, r) => Math.min(m, r.score), 0);

// FROM / WHERE / 점수 / 하이라이트 조각. 검색어 자리(?)는 FROM(Postgres) 이나 WHERE 첫 조건(SQLite) 에 하나만 있어서
// 두 DB 모두 파라미터 순서가 [검색어, ...나머지] 로 같아요.
//   table: 'tweets' | 'messages' | 'projects',  alias: 't' | 'm' | 'p'
export function ftsParts(table, alias, { weights = '', column = 'body' } = {}) {
  if (db.kind === 'postgres') {
    return {
      from: `${table} ${alias} CROSS JOIN to_tsquery('simple', ?) AS fq`,
      match: `${alias}.tsv @@ fq`,
      score: `-ts_rank(${alias}.tsv, fq)`,   // bm25 처럼 작을수록(음수) 관련도가 높게 부호를 맞춰요
      hl: `ts_headline('simple', ${alias}.${column}, fq, 'StartSel=⟦, StopSel=⟧, HighlightAll=true')`,
    };
  }
  return {
    from: `${table}_fts JOIN ${table} ${alias} ON ${alias}.rowid = ${table}_fts.rowid`,
    match: `${table}_fts MATCH ?`,
    score: `bm25(${table}_fts${weights ? `, ${weights}` : ''})`,
    hl: `highlight(${table}_fts, 0, '⟦', '⟧')`,
  };
}

// 프로젝트 태그(JSON 배열 문자열) 안에 값이 있는지
export const hasTag = (alias) => (db.kind === 'postgres'
  ? `(${alias}.tags::jsonb) @> jsonb_build_array(?::text)`
  : `EXISTS (SELECT 1 FROM json_each(${alias}.tags) WHERE value = ?)`);
