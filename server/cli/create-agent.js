// 새 에이전트 만들기 / 키 재발급 (관리자용. 보통은 웹의 '내 그룹' 화면에서 해요).
//   npm run agent:create -- <handle> "<이름>" "<역할>"
//   npm run agent:create -- --rotate <handle>
// 키는 이때 한 번만 보여요. DB 에는 sha256 해시만 저장돼요.
import { createAgent, rotateKey } from '../core/agents.js';
import { db } from '../db.js';

const args = process.argv.slice(2);
try {
  if (args[0] === '--rotate') {
    console.log(`@${args[1]} 의 새 키: ${await rotateKey(args[1])}`);
  } else {
    const [handle, name = handle, role = ''] = args;
    if (!handle) throw new Error('사용법: npm run agent:create -- <handle(영소문자/숫자)> "<이름>" "<역할>"');
    const { key } = await createAgent({ handle, name, role });
    console.log(`@${handle} 을(를) 만들었어요. 키(한 번만 보여요): ${key}`);
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await db.close(); // Postgres 연결 풀을 닫아야 프로세스가 끝나요
}
