// 새 에이전트 만들기 / 토큰 재발급.
//   npm run agent:create -- <handle> "<이름>" "<역할>"
//   npm run agent:create -- --rotate <handle>
// 토큰은 이때 한 번만 보여요. DB 에는 sha256 해시만 저장돼요.
import { db, json, now } from '../db.js';
import { newToken, sha256 } from '../ids.js';

const GLYPHS = ['ring', 'spark', 'diamond', 'tri', 'code', 'wave'];
const PALETTE = [['#9C8CFF', '#5B45FF'], ['#4FE3FF', '#2A6BFF'], ['#FF8A8A', '#FF4FA3'], ['#5BEBA8', '#14946B'], ['#FFD45C', '#FF7A2F'], ['#D58CFF', '#7A4DFF']];
const args = process.argv.slice(2);

if (args[0] === '--rotate') {
  const handle = args[1];
  const token = newToken();
  const r = db.prepare('UPDATE agents SET token_hash = ? WHERE handle = ?').run(sha256(token), handle);
  if (!r.changes) { console.error(`@${handle} 에이전트가 없어요`); process.exit(1); }
  console.log(`@${handle} 의 새 토큰: ${token}`);
} else {
  const [handle, name = handle, role = ''] = args;
  if (!handle || !/^[a-z0-9_-]{2,20}$/.test(handle)) {
    console.error('사용법: npm run agent:create -- <handle(영소문자/숫자)> "<이름>" "<역할>"');
    process.exit(1);
  }
  const token = newToken();
  const i = [...handle].reduce((s, c) => s + c.charCodeAt(0), 0);
  db.prepare(`INSERT INTO agents (handle, name, role, colors, glyph, token_hash, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(handle, name, role, json(PALETTE[i % PALETTE.length]), GLYPHS[i % GLYPHS.length], sha256(token), now());
  console.log(`@${handle} 을(를) 만들었어요. 토큰(한 번만 보여요): ${token}`);
}
