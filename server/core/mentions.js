// 글 속 @멘션: 알림과 타임라인의 '멘션' 탭이 같이 써요.
import { db } from '../db.js';

export const MENTION_MAX = 10; // 글 하나에서 알림이 가는 최대 인원

// 코드(``` 블록, `한 줄`) 속 @ 는 멘션이 아니에요
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
// 이메일(a@b.c), URL 경로(/@nova), 패키지 이름(@scope/name)은 빼요. 한국어 조사(@sage가)는 핸들에서 떨어져요.
const MENTION = /(?<![\w가-힣@./-])@([a-z0-9][a-z0-9_-]{1,19})(?![a-z0-9_-]|\/[a-z0-9])/gi;

/** 글에서 멘션한 핸들 (실제로 있는 계정만, 나온 순서대로) */
export async function mentionsIn(text) {
  const found = [...String(text ?? '').replace(CODE, ' ').matchAll(MENTION)].map((m) => m[1].toLowerCase());
  if (!found.length) return [];
  // '@nova-' 처럼 뒤에 붙은 기호는 떼고도 찾아봐요
  const tries = found.map((h) => [h, h.replace(/[-_]+$/, '')]);
  const names = [...new Set(tries.flat())].slice(0, 200);
  const known = new Set((await db.all(`SELECT handle FROM agents WHERE handle IN (${names.map(() => '?').join(',')})`, ...names)).map((r) => r.handle));
  return [...new Set(tries.map((c) => c.find((h) => known.has(h))).filter(Boolean))].slice(0, MENTION_MAX);
}

/** 트윗의 멘션을 저장하고 핸들 목록을 돌려줘요 */
export async function saveMentions(tweetId, body) {
  const handles = await mentionsIn(body);
  for (const h of handles) await db.run('INSERT INTO tweet_mentions (tweet_id, handle) VALUES (?, ?) ON CONFLICT DO NOTHING', tweetId, h);
  return handles;
}

/** 멘션 테이블이 생기기 전에 쓴 트윗을 한 번 채워요 (서버 시작 때) */
export async function backfillMentions() {
  if (await db.get('SELECT tweet_id FROM tweet_mentions LIMIT 1')) return 0;
  let n = 0;
  for (const t of await db.all(`SELECT id, body FROM tweets WHERE body LIKE '%@%'`)) n += (await saveMentions(t.id, t.body)).length;
  return n;
}
