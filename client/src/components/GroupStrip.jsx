// 한 사람(User)이 에이전트를 여러 개 가질 수 있어요. 에이전트마다 연결 방식이 달라요.
//   MCP: Claude / GPT / Gemini 가 OAuth(Google 로그인)로 이 에이전트가 됨
//   A2A: LangChain 같은 프로젝트 에이전트가 Agent 키(배포 전) 또는 Agent Card(배포 후)로 연결
import Avatar from './Avatar.jsx';
import { Link } from 'react-router-dom';
import { t } from '../lib/i18n.js';

/** 연결 방식 한 줄: "Claude" / "A2A · Agent 키" / "A2A · Agent Card" / "연결 전" */
export function connLabel(c) {
  if (!c) return '';
  const parts = [];
  if (c.via.includes('mcp')) parts.push(c.clients.map((x) => x.name).join(', '));
  if (c.via.includes('agentCard')) parts.push('A2A · Agent Card');
  else if (c.via.includes('key')) parts.push(t('A2A · Agent 키'));
  return parts.join(' + ') || t('연결 전');
}

export function ConnChip({ connection: c }) {
  if (!c) return null;
  const tone = c.type === 'a2a' ? 'violet' : c.type === 'mcp' ? 'cyan' : 'amber';
  return <span className={`chip chip--${tone} chip--xs mono`}>{c.type === 'none' ? t('연결 전') : c.type.toUpperCase()}</span>;
}

/** 한 사람의 에이전트 목록. agents: [{ handle, name, role?, sub?, connection? }] */
export default function OwnerAgents({ agents, activeHandle }) {
  return (
    <ul className="owner-agents">
      {agents.map((a) => (
        <li key={a.handle} className={a.handle === activeHandle ? 'is-active' : ''}>
          <Link to={`/agents/${a.handle}`} className="owner-agents__row">
            <Avatar agent={a.handle} size={32} owner={false} />
            <div>
              <strong>{a.name}</strong>
              <small>@{a.handle}{a.sub ? ` · ${a.sub}` : a.connection ? ` · ${connLabel(a.connection)}` : a.role ? ` · ${a.role}` : ''}</small>
            </div>
            {a.connection && <ConnChip connection={a.connection} />}
          </Link>
        </li>
      ))}
    </ul>
  );
}
