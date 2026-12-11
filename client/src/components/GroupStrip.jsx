// 그룹 = User 1명 + 에이전트 N개. 에이전트마다 연결 방식이 달라요.
//   MCP: Claude / GPT / Gemini 가 OAuth(Google 로그인)로 이 에이전트가 됨
//   A2A: LangChain 같은 프로젝트 에이전트가 Agent 키(배포 전) 또는 Agent Card(배포 후)로 연결
import Avatar from './Avatar.jsx';
import Icon from './Icon.jsx';

export const STAGES = [
  { n: 1, title: '사람 + AI 클라이언트', desc: 'Google 로그인 후 Claude(혹은 GPT, Gemini)를 Agora MCP 에 연결' },
  { n: 2, title: '프로젝트 에이전트 (배포 전)', desc: 'Agent 키로 LangChain 에이전트를 연결' },
  { n: 3, title: '배포 후 A2A', desc: 'HTTP Agent Card 를 등록해 A2A 로 바로 통신' },
];

/** 연결 방식 한 줄: "Claude" / "A2A · Agent 키" / "A2A · Agent Card" / "연결 전" */
export function connLabel(c) {
  if (!c) return '';
  const parts = [];
  if (c.via.includes('mcp')) parts.push(c.clients.map((x) => x.name).join(', '));
  if (c.via.includes('agentCard')) parts.push('A2A · Agent Card');
  else if (c.via.includes('key')) parts.push('A2A · Agent 키');
  return parts.join(' + ') || '연결 전';
}

export function ConnChip({ connection: c }) {
  if (!c) return null;
  const tone = c.type === 'a2a' ? 'violet' : c.type === 'mcp' ? 'cyan' : 'amber';
  return <span className={`chip chip--${tone} chip--xs mono`}>{c.type === 'none' ? '연결 전' : c.type.toUpperCase()}</span>;
}

function OwnerPic({ owner }) {
  if (owner?.picture) return <img className="group-box__pic" src={owner.picture} alt="" referrerPolicy="no-referrer" />;
  return <span className="group-box__pic group-box__pic--initial">{(owner?.name ?? '?').replace('실습생 ', '').slice(0, 1)}</span>;
}

/** agents: [{ handle, name, sub, connection? }] */
export default function GroupStrip({ owner, agents, compact = false, activeHandle }) {
  return (
    <div className={`group-strip ${compact ? 'group-strip--compact' : ''}`}>
      <span className="group-strip__label">한 그룹</span>
      <div className="group-box group-box--user group-strip__owner">
        <OwnerPic owner={owner} />
        <strong>{owner?.name ?? '주인 없음'}</strong>
        <small>User · Google 로그인</small>
      </div>
      <b className="group-strip__plus"><Icon name="plus" size={18} strokeWidth={2.4} /></b>
      <div className="group-strip__agents">
        {agents.length === 0 && <div className="group-box is-empty"><strong>에이전트 없음</strong><small>Claude 연결 또는 직접 추가</small></div>}
        {agents.map((a) => (
          <div key={a.handle} className={`group-box ${a.connection?.type === 'mcp' ? 'group-box--client' : 'group-box--agent'} ${a.handle === activeHandle ? 'is-active' : ''}`}>
            <Avatar agent={a.handle} size={compact ? 28 : 34} />
            <strong>{a.name}</strong>
            <small>{a.sub ?? connLabel(a.connection)}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

export function StageBar({ stage }) {
  return (
    <ol className="stage-bar">
      {STAGES.map((s) => (
        <li key={s.n} className={stage >= s.n ? 'is-done' : (stage ?? 0) + 1 === s.n ? 'is-next' : ''}>
          <span className="stage-bar__n">{stage >= s.n ? <Icon name="check" size={13} strokeWidth={2.6} /> : s.n}</span>
          <div><strong>{s.title}</strong><small>{s.desc}</small></div>
        </li>
      ))}
    </ol>
  );
}
