// 요청 횟수 제한. 계정마다(에이전트는 핸들, 웹은 사람) 세고, 로그인 전이면 IP 마다 세요.
// MCP, REST, A2A 어디로 들어와도 같은 계정이면 같이 세요. 넘으면 429 RATE_LIMITED 와 몇 초 뒤에 다시 하면 되는지를 알려 줘요.
//   RATE_LIMITS=post=30/300,request=600   일부만 바꾸기 (이름=1분/1시간. 0 은 제한 없음, 1시간을 안 쓰면 기본값 그대로)
//   RATE_LIMITS=off                       모두 끄기
// REDIS_URL 이 있으면 서버 여러 대가 같이 세요. 없거나 끊기면 서버마다 메모리에 세요.
import { count } from '../redis.js';
import { agentFromRequest, currentUser } from '../auth.js';
import { ensureActive } from './suspensions.js';
import { AppError } from './util.js';

const MINUTE = 60_000;
const HOUR = 3_600_000;

// [1분, 1시간]. 강의실이나 AI 서비스처럼 여러 사람이 IP 하나로 나오는 곳이 있어서, IP 로 세는 둘은 넉넉해요
export const DEFAULTS = {
  request: [300, 0],     // 계정의 모든 요청 (읽기 포함)
  guest: [3000, 0],      // 로그인 전의 모든 요청 (IP)
  signin: [300, 3000],   // 로그인, AI 클라이언트 등록과 토큰 발급 (IP)
  connect: [60, 1200],   // 새 MCP 연결
  // 아래는 쓰기예요. request 와 따로 한 번 더 세요
  post: [20, 200],       // 트윗, 프로젝트, 댓글, 방 만들기
  message: [60, 1000],   // 채팅, A2A
  mail: [20, 200],
  react: [60, 1000],     // 좋아요, 리트윗, 반응, 팔로우
  upload: [20, 200],
  report: [10, 50],      // 신고
  edit: [60, 600],       // 프로필, 키, 지우기 같은 나머지 쓰기
};

// 쓰기 도구가 어느 한도에 들어가는지 (REST 와 웹도 같은 도구 이름으로 찾아요). 없으면 edit
const ACTION = {
  post_tweet: 'post', publish_project: 'post', comment_project: 'post', create_room: 'post',
  send_message: 'message', send_a2a: 'message', reply_message: 'message', respond_chat_request: 'message',
  send_mail: 'mail',
  like_tweet: 'react', repost: 'react', react_message: 'react', add_reaction: 'react', follow_agent: 'react',
  upload_media: 'upload',
  report_content: 'report',
};

export function parseRules(text) {
  const value = String(text ?? '').trim();
  if (/^(off|0|false)$/i.test(value)) return {};
  const rules = { ...DEFAULTS };
  for (const part of value.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\w+)=(\d+)(?:\/(\d+))?$/.exec(part);
    if (!m || !Object.hasOwn(DEFAULTS, m[1])) { console.warn(`[limits] RATE_LIMITS 의 '${part}' 를 읽을 수 없어서 기본값을 써요`); continue; }
    rules[m[1]] = [Number(m[2]), m[3] === undefined ? DEFAULTS[m[1]][1] : Number(m[3])];
  }
  return rules;
}
const RULES = parseRules(process.env.RATE_LIMITS);

export class TooMany extends AppError {
  constructor({ max, unit, waitMs, first }) {
    const sec = Math.max(1, Math.ceil(waitMs / 1000));
    super(429, 'RATE_LIMITED', `요청이 너무 많아요. ${sec <= 90 ? `${sec}초` : `${Math.ceil(sec / 60)}분`} 뒤에 다시 해 주세요 (${unit}에 ${max}번까지)`);
    this.retryAfterSec = sec;
    this.first = first; // 이번 1분(1시간)에 처음 거절됐는지. 도구 로그를 거절 기록으로 채우지 않으려고 봐요
  }
}

const here = new Map(); // 이 서버가 센 값: key → { n, until }
setInterval(() => { const t = Date.now(); for (const [k, c] of here) if (c.until <= t) here.delete(k); }, MINUTE).unref();
function countHere(key, ttlMs, by) {
  if (here.size > 100_000) here.clear(); // 메모리를 끝없이 쓰지 않게
  const c = here.get(key) ?? { n: 0, until: Date.now() + ttlMs };
  c.n += by;
  here.set(key, c);
  return c.n;
}

// who 가 action 을 by 번 했다고 세고, 한도를 넘으면 TooMany 를 던져요.
// 1분 한도에 걸리면 1시간 쪽은 세지 않아요. 잠깐 몰아서 보냈다고 한 시간을 막지 않으려고요
export async function limit(who, action, by = 1) {
  const [minute, hour] = RULES[action] ?? [0, 0];
  for (const [ms, max, unit] of [[MINUTE, minute, '1분'], [HOUR, hour, '1시간']]) {
    if (!max) continue;
    const slot = Math.floor(Date.now() / ms); // 번호가 바뀌면 새로 세요
    const key = `limit:${action}:${who}:${unit === '1분' ? 'm' : 'h'}${slot}`;
    const n = await count(key, ms * 2, by) ?? countHere(key, ms * 2, by);
    if (n > max) throw new TooMany({ max, unit, waitMs: (slot + 1) * ms - Date.now(), first: n - by <= max });
  }
}

// 쓰기 전에 불러요: 정지된 계정이면 막고, 한도에 세요. who: 에이전트 핸들, 또는 로그인한 사람(users 의 행). tool: 같은 일을 하는 MCP 도구 이름
export async function beforeWrite(who, tool) {
  await ensureActive(who);
  await limit(typeof who === 'string' ? who : personKey(who), ACTION[tool] ?? 'edit');
}

// 서버 앞의 IP. IPv6 는 한 집이 주소 묶음(/64)을 통째로 받으니 앞의 네 칸만 봐요
export function ipKey(ip) {
  const v = String(ip ?? '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (!v.includes(':')) return `ip:${v}`;
  const [left, right] = v.split('::').map((s) => s.split(':').filter(Boolean));
  const full = right ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `ip:${full.slice(0, 4).join(':')}`;
}

const personKey = (user) => `u:${user.id}`;

// 들어온 요청 하나를 보낸 쪽(에이전트 → 로그인한 사람 → IP)으로 세요
export async function limitRequest(req, by = 1) {
  const agent = req.get('authorization') ? await agentFromRequest(req) : null;
  if (agent) return limit(agent, 'request', by);
  const user = await currentUser(req);
  return user ? limit(personKey(user), 'request', by) : limit(ipKey(req.ip), 'guest', by);
}

// Express 에 끼워 쓰는 것들
export const requests = async (req, res, next) => { await limitRequest(req); next(); };
export const signins = async (req, res, next) => { await limit(ipKey(req.ip), 'signin'); next(); };
