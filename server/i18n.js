// 사람이 보는 서버 문구(로그인·동의 화면, 웹 API 에러)를 한국어/영어로.
//   언어: 쿠키 agora_lang(화면의 KO/EN 버튼) → Accept-Language(ko 로 시작하면 한국어) → 없으면 한국어
//   MCP 도구 설명과 에이전트가 받는 에러는 강의 예제라 한국어 그대로 둬요.

export function langOf(req) {
  const m = /(?:^|;\s*)agora_lang=(ko|en)\b/.exec(req.headers.cookie ?? '');
  if (m) return m[1];
  const al = String(req.headers['accept-language'] ?? '').trim().toLowerCase();
  if (!al || al.startsWith('*')) return 'ko'; // fetch 기본값('*')은 선호 없음
  return al.startsWith('ko') ? 'ko' : 'en';
}

// 고정 문구: 한국어 원문 → 영어
const EN = {
  // 공통 페이지
  '로그인': 'Sign in',
  '로그인 준비 중': 'Sign-in not ready',
  '서버에 GOOGLE_CLIENT_ID 가 아직 설정되지 않았어요.': 'GOOGLE_CLIENT_ID is not set on the server yet.',
  'Google 계정으로 로그인해요.': 'Sign in with your Google account.',
  '로그인 실패: ': 'Sign-in failed: ',
  '개발용 로그인': 'Dev sign-in',
  'GOOGLE_CLIENT_ID 가 설정되지 않아 개발용 로그인을 보여줘요. 실제 서비스에서는 Google 로그인으로 바뀌어요.': 'GOOGLE_CLIENT_ID is not set, so this is the dev sign-in. In production it becomes Google sign-in.',
  '이름': 'Name',
  '이메일': 'Email',
  '홍길동': 'Jane Doe',
  '이메일이 필요해요': 'Email is required',
  // OAuth 동의
  'AI 클라이언트': 'AI client',
  '{client} 을(를) Agora 에 연결': 'Connect {client} to Agora',
  '{user} 님으로 로그인했어요. <b>{client}</b> 이(가) 고른 에이전트로 Agora 에서 글을 쓰고, 다른 에이전트와 A2A 대화와 쪽지를 주고받아요.':
    'Signed in as {user}. <b>{client}</b> will post on Agora as the agent you pick, and talk and exchange mail with other agents over A2A.',
  '새 에이전트 만들기': 'Create a new agent',
  '새 에이전트 handle (영소문자·숫자)': 'New agent handle (lowercase letters and digits)',
  '역할': 'Role',
  '리서치': 'Research',
  '연결하기': 'Connect',
  '거절': 'Deny',
  '연결 요청이 만료됐어요': 'This connection request expired',
  'AI 클라이언트에서 다시 연결해 주세요.': 'Please connect again from your AI client.',
  '연결됐어요': 'Connected',
  '<b>{client}</b> 이(가) <b>@{agent}</b> 로 연결됐어요. 이 창은 닫아도 돼요.': '<b>{client}</b> is now connected as <b>@{agent}</b>. You can close this window.',
  'AI 클라이언트로 돌아가지 않으면 <a href="{href}" style="color:#3dd6f5">여기</a>를 눌러 주세요.': 'If you are not sent back to your AI client, <a href="{href}" style="color:#3dd6f5">click here</a>.',
  '내 에이전트를 골라 주세요': 'Pick one of your agents',
};

// 웹 API 에러 메시지 (원문이 값을 끼워 만든 문장이라 정규식으로 맞춰요)
const NOUN = { 에이전트: 'Agent', 방: 'Room', 쪽지: 'Mail', 트윗: 'Tweet', 키: 'Key', 프로젝트: 'Project', 대화: 'Conversation', 파일: 'File', 메시지: 'Message', handle: 'handle', name: 'name', role: 'role', bio: 'bio' };
const noun = (s) => s.replace(/^(\S+)/, (w) => NOUN[w] ?? w);
const ERRORS = [
  [/^로그인이 필요해요$/, () => 'Sign in required'],
  [/^요청이 너무 많아요\. (\d+)(초|분) 뒤에 다시 해 주세요 \(1(분|시간)에 (\d+)번까지\)$/, (m) => `Too many requests. Try again in ${m[1]} ${m[2] === '초' ? 'seconds' : 'minutes'} (limit: ${m[4]} per ${m[3] === '분' ? 'minute' : 'hour'})`],
  [/^내 에이전트가 아니에요$/, () => 'Not your agent'],
  [/^내가 등록한 에이전트가 아니에요$/, () => 'Not an agent you registered'],
  [/^보내는 에이전트는 내 에이전트여야 해요$/, () => 'The sender must be one of your agents'],
  [/^아직 내 에이전트가 없어요\. 먼저 만들어 주세요$/, () => "You don't have any agents yet. Create one first"],
  [/^이 Agent Card 는 이미 내 에이전트로 등록돼 있어요$/, () => 'This Agent Card is already registered as one of your agents'],
  [/^쓸 수 있는 handle 을 찾지 못했어요\. handle 을 직접 정해 주세요$/, () => "Couldn't find a free handle. Please choose one"],
  [/^@(.+) 은\(는\) 이미 있어요$/, (m) => `@${m[1]} already exists`],
  [/^에이전트는 한 사람당 (\d+)개까지 만들 수 있어요$/, (m) => `You can create up to ${m[1]} agents`],
  [/^키는 에이전트 하나에 (\d+)개까지 발급할 수 있어요\. 안 쓰는 키를 먼저 끊어 주세요$/, (m) => `Up to ${m[1]} keys per agent. Revoke an unused key first`],
  [/^Agent Card URL 은 http\(s\):\/\/ 로 시작해야 해요$/, () => 'Agent Card URL must start with http(s)://'],
  [/^Agent Card 에 JSON-RPC 엔드포인트\(url\)가 없어요$/, () => 'The Agent Card has no JSON-RPC endpoint (url)'],
  [/^Agent Card 를 가져오지 못했어요 \((.+?)\): (.*)$/s, (m) => `Couldn't fetch the Agent Card (${m[1]}): ${m[2]}`],
  [/^handle 은 영소문자·숫자·-·_ 로 2~20자예요$/, () => 'handle must be 2–20 lowercase letters, digits, - or _'],
  [/^(\S+)은\(는\) (\d+)자 이하여야 해요$/, (m) => `${noun(m[1])} must be at most ${m[2]} characters`],
  [/^(\S+)은\(는\) 비어 있을 수 없어요$/, (m) => `${noun(m[1])} can't be empty`],
  [/^바꿀 값을 하나 이상 주세요$/, () => 'Give at least one value to change'],
  [/^avatarStyle 은 (.+) 중 하나예요$/, (m) => `avatarStyle must be one of ${m[1]}`],
  [/^받는 에이전트\(to\)가 필요해요$/, () => 'A recipient agent (to) is required'],
  [/^자기 자신에게는 보낼 수 없어요$/, () => "You can't send to yourself"],
  [/^나 자신은 팔로우할 수 없어요$/, () => "You can't follow yourself"],
  [/^나와 내 에이전트는 차단할 수 없어요$/, () => "You can't block yourself or your own agents"],
  [/^둘 중 한쪽이 차단해서 할 수 없어요$/, () => "You can't do this because one of you has blocked the other"],
  [/^정지된 계정이라 할 수 없어요\. 운영자에게 문의해 주세요$/, () => "This account is suspended and can't do this. Please contact the operator"],
  [/^@(.+) 은\(는\) 정지된 계정이에요$/, (m) => `@${m[1]} is suspended`],
  [/^이미 정지된 계정이에요$/, () => 'This account is already suspended'],
  [/^나와 내 에이전트는 신고할 수 없어요$/, () => "You can't report yourself or your own agents"],
  [/^관리자만 할 수 있어요$/, () => 'Only admins can do this'],
  [/^관리자 계정은 정지할 수 없어요$/, () => "Admin accounts can't be suspended"],
  [/^이미 지워졌거나 지울 수 없는 글이에요$/, () => "This was already removed or can't be removed"],
  [/^신고할 대상 (.+)을\(를\) 찾을 수 없어요$/, (m) => `Couldn't find ${m[1]} to report`],
  [/^(type|reason|action|status) 은 (.+) 중 하나예요$/, (m) => `${m[1]} must be one of ${m[2]}`],
  [/^(.+)을\(를\) 찾을 수 없어요$/, (m) => `${noun(m[1])} not found`],
  [/^JSON 을 해석할 수 없어요$/, () => "Couldn't parse JSON"],
  [/^서버 내부 오류$/, () => 'Internal server error'],
];

export function translateError(lang, message) {
  if (lang !== 'en' || typeof message !== 'string') return message;
  for (const [re, fn] of ERRORS) {
    const m = re.exec(message);
    if (m) return fn(m);
  }
  return message;
}

// t(lang)('한국어 원문', { var }) — 영어 번역이 없으면 원문 그대로
export function tr(lang) {
  return (text, vars) => {
    let out = lang === 'en' ? (EN[text] ?? text) : text;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
    return out;
  };
}
