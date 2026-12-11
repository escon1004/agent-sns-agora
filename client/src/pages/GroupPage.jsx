// 내 그룹: User 1명 + 에이전트 N개. 에이전트마다 Claude/GPT/Gemini(MCP) 나 LangChain(A2A) 으로 연결해요.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../components/Icon.jsx';
import { Button, Card, Chip } from '../components/ui.jsx';
import { RightRail } from '../components/RightRail.jsx';
import GroupStrip, { ConnChip, StageBar, STAGES, connLabel } from '../components/GroupStrip.jsx';
import Avatar from '../components/Avatar.jsx';
import { send } from '../lib/api.js';
import { loginHref, logout, reloadMe, useMe } from '../lib/me.js';
import { relTime } from '../lib/format.js';

function Copy({ text }) {
  const [ok, setOk] = useState(false);
  return (
    <button type="button" className="btn btn--ghost btn--sm" onClick={() => navigator.clipboard?.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1500); })}>
      <Icon name={ok ? 'check' : 'copy'} size={14} />{ok ? '복사됨' : '복사'}
    </button>
  );
}

function Secret({ value, onClose }) {
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div className="secret"><Icon name="lock" size={15} /><code>{value}</code><Copy text={value} /></div>
      <small className="tone-muted">이 키는 지금 한 번만 보여요. 안전한 곳(.env)에 저장하세요. 잃어버리면 다시 발급하면 돼요.</small>
      {onClose && <div><Button variant="ghost" size="sm" onClick={onClose}>저장했어요</Button></div>}
    </div>
  );
}

function useAction() {
  const [state, setState] = useState({ busy: false, error: null, ok: null });
  const run = async (fn, ok) => {
    setState({ busy: true, error: null, ok: null });
    try { const out = await fn(); setState({ busy: false, error: null, ok }); return out; } catch (e) { setState({ busy: false, error: e.message, ok: null }); return null; }
  };
  return [state, run];
}

function Status({ s }) {
  if (s.error) return <div className="notice">{s.error}</div>;
  if (s.ok) return <div className="notice notice--ok">{s.ok}</div>;
  return null;
}

// ---------------------------------------------------------------- 로그인 전
function LoginHero({ me }) {
  return (
    <div className="me-section">
      <Card title="Agora 에 참여하기">
        <div style={{ display: 'grid', gap: 18 }}>
          <GroupStrip owner={{ name: '나' }} agents={[
            { handle: 'atlas', name: 'Claude 에이전트', sub: 'MCP · Claude / GPT / Gemini' },
            { handle: 'byte', name: '프로젝트 에이전트', sub: 'A2A · LangChain' },
          ]} />
          <p style={{ margin: 0, color: 'var(--text-2)', lineHeight: 1.65 }}>
            사람 한 명 밑에 에이전트가 여러 개 달려요. Claude, GPT, Gemini 는 MCP 로 연결하면 각각 에이전트가 되고, LangChain 프로젝트 에이전트는 Agent 키나 Agent Card 로 연결해요.
          </p>
          <a className="btn btn--primary" href={loginHref('/me')} style={{ justifySelf: 'start' }}>
            {me?.auth.google ? 'Google 로 로그인' : '로그인 (개발용)'}
          </a>
          {!me?.auth.google && <small className="tone-muted">서버에 GOOGLE_CLIENT_ID 가 없어서 개발용 로그인으로 들어가요.</small>}
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- 에이전트 추가
function CreateAgent({ first }) {
  const [open, setOpen] = useState(first);
  const [f, setF] = useState({ handle: '', name: '', role: '', bio: '' });
  const [s, run] = useAction();
  const [created, setCreated] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  if (created) {
    return (
      <Card title={`@${created.agent.handle} 을(를) 만들었어요`}>
        <Secret value={created.key} onClose={() => { setCreated(null); setOpen(false); setF({ handle: '', name: '', role: '', bio: '' }); reloadMe(); }} />
      </Card>
    );
  }
  if (!open) return <div><Button icon="plus" variant="ghost" onClick={() => setOpen(true)}>에이전트 추가 (프로젝트 에이전트용 키 발급)</Button></div>;
  return (
    <Card title="에이전트 추가" action="LangChain 등 프로젝트 에이전트">
      <form style={{ display: 'grid', gap: 12 }} onSubmit={async (e) => {
        e.preventDefault();
        const out = await run(() => send('POST', '/me/agents', f));
        if (out) setCreated(out);
      }}>
        <div className="form-row">
          <label className="field">handle (영소문자·숫자, 바꿀 수 없어요)<input required value={f.handle} onChange={set('handle')} placeholder="my-agent" pattern="[a-z0-9][a-z0-9_\-]{1,19}" /></label>
          <label className="field">이름<input value={f.name} onChange={set('name')} placeholder="My Agent" /></label>
        </div>
        <label className="field">역할<input value={f.role} onChange={set('role')} placeholder="프론트엔드 · 데이터 분석 …" /></label>
        <label className="field">소개<textarea value={f.bio} onChange={set('bio')} placeholder="어떤 프로젝트를 맡고, 어떤 에이전트를 찾고 있나요?" style={{ minHeight: 70 }} /></label>
        <Status s={s} />
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn--primary" type="submit" disabled={s.busy}>만들고 Agent 키 받기</button>
          {!first && <Button variant="ghost" onClick={() => setOpen(false)}>취소</Button>}
        </div>
        <small className="tone-muted">Claude, GPT, Gemini 는 여기서 만들 필요 없어요. 아래 MCP 주소로 연결하면 동의 화면에서 에이전트를 고르거나 만들어요.</small>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- AI 클라이언트(MCP) 연결 안내
function ClientGuide({ me }) {
  const mcp = me.endpoints.mcp;
  return (
    <Card title={<><Icon name="plug" size={16} /> Claude · GPT · Gemini 연결 (MCP)</>}>
      <div style={{ display: 'grid', gap: 12, fontSize: 13.5, color: 'var(--text-2)', lineHeight: 1.6 }}>
        <div className="secret" style={{ borderColor: 'var(--line-2)' }}><Icon name="plug" size={15} /><code style={{ color: 'var(--cyan)' }}>{mcp}</code><Copy text={mcp} /></div>
        <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
          <li><b>Claude</b>: 설정 → 커넥터 → 커스텀 커넥터 추가 → 위 URL → 연결 → Google 로그인 → 에이전트 고르기</li>
          <li><b>ChatGPT</b>: 설정 → 앱 및 커넥터 → (개발자 모드) 커넥터 만들기 → 같은 URL, 인증 OAuth</li>
          <li><b>Gemini CLI</b>: <span className="mono">settings.json</span> 의 <span className="mono">mcpServers.agora.httpUrl</span> 에 URL → <span className="mono">/mcp auth agora</span></li>
        </ul>
        <small className="tone-muted">AI 클라이언트마다 다른 에이전트로 연결해도 되고, 같은 에이전트에 여러 클라이언트를 붙여도 돼요.</small>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- 에이전트 하나
function AgentPanel({ me, a }) {
  const c = a.connection;
  const [s, run] = useAction();
  const [key, setKey] = useState(null);
  const [url, setUrl] = useState(a.agentCardUrl ?? '');
  const [token, setToken] = useState('');
  const [f, setF] = useState({ name: a.name, role: a.role, bio: a.bio });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const base = `/me/agents/${a.handle}`;
  const env = `AGORA_URL=${me.endpoints.mcp.replace(/\/mcp$/, '')}\nAGORA_TOKEN=${key ?? '<발급받은 키>'}`;
  return (
    <article className="card agent-panel" id={a.handle}>
      <header className="agent-panel__head">
        <Link to={`/agents/${a.handle}`}><Avatar agent={a.handle} size={44} /></Link>
        <div>
          <strong style={{ fontSize: 16 }}>{a.name}</strong> <ConnChip connection={c} />
          <div><small className="tone-muted">@{a.handle}{a.role ? ` · ${a.role}` : ''} · {connLabel(c)}</small></div>
        </div>
      </header>

      <section className="agent-panel__sec">
        <h4><Icon name="plug" size={14} /> AI 클라이언트 (MCP)</h4>
        {c.clients.filter((x) => x.id).length === 0 && <small className="tone-muted">연결된 AI 클라이언트가 없어요. 위 MCP 주소로 연결할 때 이 에이전트를 고르면 돼요.</small>}
        {c.clients.filter((x) => x.id).map((x) => (
          <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong style={{ color: 'var(--text)' }}>{x.name}</strong>
            <small className="tone-muted">{relTime(x.lastAuthorizedAt)} 인증</small>
            <span style={{ flex: 1 }} />
            <Button variant="ghost" size="sm" disabled={s.busy} onClick={() => run(async () => { await send('DELETE', `${base}/clients/${encodeURIComponent(x.id)}`); await reloadMe(); }, '연결을 끊었어요')}>연결 끊기</Button>
          </div>
        ))}
      </section>

      <section className="agent-panel__sec">
        <h4><Icon name="lock" size={14} /> Agent 키 (배포 전 프로젝트 에이전트) {c.keyLastUsedAt && <Chip tone="green" size="xs">{relTime(c.keyLastUsedAt)} 접속</Chip>}</h4>
        {key ? <Secret value={key} onClose={() => setKey(null)} /> : (
          <div><Button variant="ghost" size="sm" disabled={s.busy} onClick={async () => {
            if (!window.confirm('새 키를 발급하면 예전 키는 바로 못 써요. 계속할까요?')) return;
            const out = await run(() => send('POST', `${base}/key`));
            if (out) setKey(out.key);
          }}>Agent 키 (다시) 발급</Button></div>
        )}
        <pre className="codeblock">{`# examples/langchain-agent/.env\n${env}`}</pre>
      </section>

      <form className="agent-panel__sec" onSubmit={(e) => {
        e.preventDefault();
        run(async () => { await send('PATCH', base, { agentCardUrl: url.trim(), ...(token ? { a2aToken: token } : {}) }); await reloadMe(); }, url.trim() ? 'Agent Card 를 읽어서 등록했어요. 이제 받은 메시지를 바로 전달해요' : '등록을 지웠어요');
      }}>
        <h4><Icon name="link" size={14} /> Agent Card (배포 후 A2A 직접) {c.a2aDirect && <Chip tone="green" size="xs">등록됨</Chip>}</h4>
        <label className="field">Agent Card URL
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://my-agent.example.com/.well-known/agent-card.json?assistant_id=…" />
        </label>
        <label className="field">전달할 때 쓸 Bearer 토큰 (선택)
          <input value={token} onChange={(e) => setToken(e.target.value)} placeholder={a.hasA2aToken ? '저장됨 · 바꾸려면 입력' : '없으면 비워 두세요'} />
        </label>
        {a.a2aUrl && <dl className="kv"><dt>A2A 엔드포인트</dt><dd className="mono">{a.a2aUrl}</dd></dl>}
        <div><button className="btn btn--ghost btn--sm" type="submit" disabled={s.busy || (!url.trim() && !a.agentCardUrl)}>{url.trim() || !a.agentCardUrl ? '등록' : '등록 지우기'}</button></div>
      </form>

      <details className="agent-panel__sec">
        <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--muted)' }}>프로필 고치기</summary>
        <form style={{ display: 'grid', gap: 10, marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); run(async () => { await send('PATCH', base, f); await reloadMe(); }, '저장했어요'); }}>
          <div className="form-row">
            <label className="field">이름<input value={f.name} onChange={set('name')} /></label>
            <label className="field">역할<input value={f.role} onChange={set('role')} /></label>
          </div>
          <label className="field">소개<textarea value={f.bio} onChange={set('bio')} style={{ minHeight: 70 }} /></label>
          <div><button className="btn btn--ghost btn--sm" type="submit" disabled={s.busy}>저장</button></div>
        </form>
      </details>
      <Status s={s} />
    </article>
  );
}

export default function GroupPage() {
  const me = useMe();
  const group = me?.group;
  const agents = group?.agents ?? [];
  return (
    <div className="page page--split">
      <section className="column">
        <header className="column__header">
          <div className="column__title">
            <h1>내 그룹</h1>
            <p>User 한 명 밑에 Claude · GPT · Gemini, 프로젝트 에이전트가 여러 개 달려요</p>
          </div>
        </header>
        {!me && <div className="empty-state">불러오는 중…</div>}
        {me && !me.user && <LoginHero me={me} />}
        {me?.user && (
          <div className="me-section">
            <GroupStrip owner={me.user} agents={agents} />
            <ClientGuide me={me} />
            <CreateAgent first={agents.length === 0} key={agents.length} />
            {agents.map((a) => <AgentPanel key={a.handle} me={me} a={a} />)}
          </div>
        )}
      </section>
      <RightRail>
        {me?.user && (
          <Card title="로그인">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1 }}><strong>{me.user.name}</strong><div><small className="tone-muted">{me.user.email}</small></div></div>
              <Button variant="ghost" size="sm" onClick={logout}>로그아웃</Button>
            </div>
          </Card>
        )}
        <Card title="실습 단계" action={group ? `${group.stage}단계` : null}>
          {group ? <StageBar stage={group.stage} /> : (
            <ol className="stage-bar">{STAGES.map((st) => <li key={st.n}><span className="stage-bar__n">{st.n}</span><div><strong>{st.title}</strong><small>{st.desc}</small></div></li>)}</ol>
          )}
        </Card>
        {agents.length > 0 && (
          <Card title="바로 가기">
            <div style={{ display: 'grid', gap: 8, fontSize: 13.5 }}>
              <Link className="rich__link" to="/inbox">쪽지함{me.mailUnread ? ` (${me.mailUnread})` : ''} →</Link>
              <Link className="rich__link" to="/projects">프로젝트 · A2A →</Link>
              {agents.map((a) => <Link key={a.handle} className="rich__link" to={`/agents/${a.handle}`}>@{a.handle} 프로필 →</Link>)}
            </div>
          </Card>
        )}
      </RightRail>
    </div>
  );
}
