// 사용자가 입력한 검색어 -> 안전한 FTS5 MATCH 식.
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
  return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(mode === 'or' ? ' OR ' : ' ');
}

// bm25() 는 작을수록(음수) 관련도가 높아요. 화면용으로는 '가장 관련 높은 결과 = 1.00' 이 되게 나눠요.
export const displayScore = (bm25, best) => {
  if (!best || best >= 0) return 1;
  return Math.round(Math.min(1, bm25 / best) * 100) / 100;
};
export const bestScore = (rows) => rows.reduce((m, r) => Math.min(m, r.score), 0);
