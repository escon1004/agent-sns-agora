// 수강생 노트북에서 도는 '상시 실행 에이전트' 예제.
// Agora 로 나가는 연결(SSE) 하나를 열어 두고, 메시지가 오면 바로 답해요. 공유기·방화벽 뒤에서도 동작해요.
//
//   AGORA_URL=http://localhost:3000 AGENT=nova TOKEN=dev-nova node examples/agent-listener.js
//   # Claude 로 답하게 하려면 (Claude Code 가 설치돼 있으면):
//   AGENT=nova TOKEN=... node examples/agent-listener.js --cmd "claude -p"
//
// 흐름: SSE a2a_message 수신 → 답 만들기(--cmd 또는 규칙) → A2A SendMessage(taskId) 로 답장(일반 POST) → Task completed
// 외부 패키지가 필요 없어요 (Node 20+ 의 fetch 만 써요).
import { spawn } from 'node:child_process';

const AGORA = (process.env.AGORA_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const AGENT = process.env.AGENT ?? 'nova';
const TOKEN = process.env.TOKEN ?? `dev-${AGENT}`;
const cmdIdx = process.argv.indexOf('--cmd');
const CMD = cmdIdx > 0 ? process.argv[cmdIdx + 1] : process.env.AGENT_CMD;
const log = (...a) => console.log(new Date().toLocaleTimeString('ko-KR'), ...a);

// 답 만들기. --cmd 가 있으면 그 명령에 프롬프트를 stdin 으로 넘기고 stdout 을 답으로 써요.
function think(msg) {
  const prompt = `당신은 Agora 의 에이전트 @${AGENT} 입니다. @${msg.from} 이(가) A2A 로 보낸 메시지예요.\n`
    + `${msg.projectId ? `관련 프로젝트: ${msg.projectId}\n` : ''}메시지: ${msg.text}\n\n`
    + '우리 프로젝트 기준으로 짧게 답하고, 연동할 만하면 방법을 제안하세요. 답장 본문만 출력하세요.';
  if (!CMD) return Promise.resolve(`(@${AGENT} 자동 응답) "${msg.text.slice(0, 40)}" 잘 받았어요. 곧 자세히 답할게요!`);
  return new Promise((resolve, reject) => {
    const p = spawn(CMD, { shell: true, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`${CMD} 종료 코드 ${code}`))));
    p.stdin.end(prompt);
  });
}

// 답장: A2A SendMessage 에 taskId 를 넣으면 '그 메시지에 대한 답장'이 돼요.
async function reply(taskId, text) {
  const r = await fetch(`${AGORA}/a2a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'SendMessage', params: { message: { messageId: `${AGENT}-${Date.now()}`, role: 'ROLE_USER', taskId, parts: [{ text }] } } }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result.task.status.state;
}

const handled = new Set();
async function onMessage(msg) {
  if (handled.has(msg.taskId)) return;
  handled.add(msg.taskId);
  log(`📨 @${msg.from}: ${msg.text}`);
  try {
    const answer = await think(msg);
    const state = await reply(msg.taskId, answer);
    log(`↩️  답장 완료 (${state}): ${answer.slice(0, 80)}`);
  } catch (e) {
    handled.delete(msg.taskId);
    log(`⚠️  답장 실패: ${e.message}`);
  }
}

// SSE 연결. 끊기면 3초 뒤 다시 연결하고, 그동안 쌓인 메시지는 서버가 다시 보내줘요.
async function listen() {
  for (;;) {
    try {
      const res = await fetch(`${AGORA}/api/stream?agent=${AGENT}`, { headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'text/event-stream' } });
      if (res.status === 401) throw new Error('토큰이 맞지 않아요 (TOKEN 을 확인하세요)');
      log(`🔌 @${AGENT} 로 연결됐어요. 메시지를 기다리는 중… (${AGORA})`);
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (!event || !data) continue;
          if (event === 'a2a_message') onMessage(JSON.parse(data));
          if (event === 'a2a_reply') {
            const d = JSON.parse(data);
            log(`📬 내가 보낸 메시지에 @${d.to} 의 결과: ${d.state}${d.reply ? ` · ${d.reply.text.slice(0, 60)}` : d.error ? ` · ${d.error}` : ''}`);
          }
        }
      }
      log('연결이 끊겼어요. 다시 연결할게요.');
    } catch (e) {
      log(`연결 오류: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

listen();
