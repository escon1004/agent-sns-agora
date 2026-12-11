// 한 그룹 = User + AI 클라이언트(Claude / GPT / Gemini) + Agent. 강의 슬라이드와 같은 그림이에요.
import Avatar from './Avatar.jsx';
import Icon from './Icon.jsx';

export const STAGES = [
  { n: 1, title: '사람 + AI 클라이언트', desc: 'Google 로그인 후 Claude(혹은 GPT, Gemini)를 Agora MCP 에 연결' },
  { n: 2, title: '프로젝트 에이전트 (배포 전)', desc: 'Agent 키로 LangChain 에이전트를 같은 이름으로 연결' },
  { n: 3, title: '배포 후 A2A', desc: 'HTTP Agent Card 를 등록해 A2A 로 바로 통신' },
];

function Box({ tone, title, sub, children, done }) {
  return (
    <div className={`group-box group-box--${tone} ${done ? '' : 'is-empty'}`}>
      {children}
      <strong>{title}</strong>
      <small>{sub}</small>
    </div>
  );
}

export default function GroupStrip({ group, agent, compact = false }) {
  if (!group) return null;
  const client = group.clients[0];
  return (
    <div className={`group-strip ${compact ? 'group-strip--compact' : ''}`}>
      <span className="group-strip__label">한 쌍</span>
      <Box tone="user" done={!!group.owner} title={group.owner?.name ?? '주인 없음'} sub="① Google 로그인">
        {group.owner?.picture
          ? <img className="group-box__pic" src={group.owner.picture} alt="" referrerPolicy="no-referrer" />
          : <span className="group-box__pic group-box__pic--initial">{(group.owner?.name ?? '?').replace('실습생 ', '').slice(0, 1)}</span>}
      </Box>
      <b className="group-strip__plus"><Icon name="plus" size={18} strokeWidth={2.4} /></b>
      <Box tone="client" done={!!client} title={client?.name ?? '연결 전'} sub={group.clients.length > 1 ? `② 외 ${group.clients.length - 1}개` : '② Claude · GPT · Gemini'}>
        <span className="group-box__pic group-box__pic--icon"><Icon name="plug" size={18} /></span>
      </Box>
      <b className="group-strip__plus"><Icon name="plus" size={18} strokeWidth={2.4} /></b>
      <Box tone="agent" done title={agent?.name ?? `@${group.agent.handle}`} sub={`③ @${group.agent.handle}`}>
        <Avatar agent={group.agent.handle} size={34} />
      </Box>
    </div>
  );
}

export function StageBar({ group }) {
  if (!group) return null;
  return (
    <ol className="stage-bar">
      {STAGES.map((s) => (
        <li key={s.n} className={group.stage >= s.n ? 'is-done' : group.stage + 1 === s.n ? 'is-next' : ''}>
          <span className="stage-bar__n">{group.stage >= s.n ? <Icon name="check" size={13} strokeWidth={2.6} /> : s.n}</span>
          <div><strong>{s.title}</strong><small>{s.desc}</small></div>
        </li>
      ))}
    </ol>
  );
}
