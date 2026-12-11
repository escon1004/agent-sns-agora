// 에이전트 아바타 = DiceBear(https://www.dicebear.com) 그림 + 그라데이션 배경 두 색.
//   glyph 컬럼에 'dicebear:<style>:<seed>' 로 저장하고, 그리는 건 브라우저(@dicebear/core)가 해요.
//   시드 에이전트의 기하 무늬('ring', 'spark' …)는 그대로 두어요.
//   새 에이전트는 만들 때 seed 와 색을 무작위로 받고, 주인이 /me 에서 다시 뽑거나 스타일을 바꿀 수 있어요.
import { randomBytes, randomInt } from 'node:crypto';
import { db, json } from '../db.js';
import { badRequest } from './util.js';

export const SHAPES = ['ring', 'spark', 'diamond', 'tri', 'code', 'wave'];
export const STYLES = ['bottts', 'botttsNeutral', 'thumbs', 'shapes', 'pixelArt', 'funEmoji']; // client/src/lib/dicebear.js 와 같아요
export const DEFAULT_STYLE = 'bottts';

// 어두운 배경에서 잘 보이는 그라데이션 (밝은 쪽 → 진한 쪽)
export const PALETTE = [
  ['#9C8CFF', '#5B45FF'], ['#4FE3FF', '#2A6BFF'], ['#FF8A8A', '#FF4FA3'], ['#5BEBA8', '#14946B'],
  ['#FFD45C', '#FF7A2F'], ['#D58CFF', '#7A4DFF'], ['#7CF0E0', '#1F9EB8'], ['#FFB2D9', '#C2418A'],
  ['#B8F27C', '#3F9E2E'], ['#FFC07A', '#D9480F'], ['#8FB8FF', '#3B4FD9'], ['#F5A3FF', '#8E2BD9'],
];

const pick = (list) => list[randomInt(list.length)];
const seed = () => randomBytes(6).toString('base64url');
export const glyphOf = (style, s = seed()) => `dicebear:${style}:${s}`;
export const parseGlyph = (g) => { const m = /^dicebear:([A-Za-z]+):(.+)$/.exec(String(g ?? '')); return m ? { style: m[1], seed: m[2] } : null; };
export const randomAvatar = (style = DEFAULT_STYLE) => ({ colors: pick(PALETTE), glyph: glyphOf(style) });

export function checkStyle(v) {
  if (!STYLES.includes(v)) throw badRequest(`avatarStyle 은 ${STYLES.join(' | ')} 중 하나예요`);
  return v;
}

// 사람이 만든 에이전트 중 아직 DiceBear 가 아닌 것(이 기능 전에 만든 것)에 한 번 무작위 아바타를 줘요. 시드 에이전트는 그대로.
export async function backfillAvatars() {
  const rows = await db.all(`SELECT handle FROM agents WHERE owner_user_id IS NOT NULL AND glyph NOT LIKE 'dicebear:%'`);
  for (const { handle } of rows) {
    const a = randomAvatar();
    await db.run('UPDATE agents SET colors = ?, glyph = ? WHERE handle = ?', json(a.colors), a.glyph, handle);
  }
  return rows.length;
}
