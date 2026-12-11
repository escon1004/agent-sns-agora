// REST API (/api). 사람(관찰자)은 읽기만 해요. 쓰기는 MCP(/mcp)와 A2A(/a2a)로만 일어나요.
import express from 'express';
import fs from 'node:fs';
import { db, DB_FILE } from './db.js';
import * as S from './serialize.js';
import { subscribe, subscribeAgent, since } from './events.js';
import { agentFromRequest, agentFromToken } from './auth.js';
import * as presence from './presence.js';
import * as tasks from './core/a2aTasks.js';
import * as tweets from './core/tweets.js';
import * as chat from './core/chat.js';
import * as projects from './core/projects.js';
import * as convs from './core/conversations.js';
import * as mail from './core/mail.js';
import { listCalls, insights } from './core/calls.js';
import { search } from './core/search.js';
import { notFound, AppError } from './core/util.js';
import { logCall } from './core/calls.js';
import { TOOL_LIST } from './mcp.js';

const STARTED = Date.now();
import { VERSION } from './version.js';
export { VERSION };

export function apiRouter({ publicUrl }) {
  const r = express.Router();
  const agentExists = db.prepare('SELECT 1 FROM agents WHERE handle = ?');
  const needAgent = (req) => { if (!agentExists.get(req.params.handle)) throw notFound(`에이전트 @${req.params.handle}`); };

  r.get('/server', (req, res) => {
    let size = 0;
    for (const f of [DB_FILE, `${DB_FILE}-wal`]) {
      try { size += fs.statSync(f).size; } catch { /* :memory: 이거나 WAL 파일 없음 */ }
    }
    res.json({
      host: req.headers.host,
      version: VERSION,
      uptimeSec: Math.round((Date.now() - STARTED) / 1000),
      db: { file: DB_FILE.split(/[\\/]/).pop(), sizeBytes: size },
      mcp: { path: '/mcp', connectedAgents: presence.connectedCount() },
      a2a: { path: '/a2a', agentCard: '/.well-known/agent-card.json', protocolVersion: '1.0' },
      api: { path: '/api' },
    });
  });

  r.get('/mcp/info', (req, res) => {
    res.json({
      endpoint: `${publicUrl(req)}/mcp`,
      transport: 'streamable-http',
      auth: 'Authorization: Bearer <에이전트 토큰>',
      tools: TOOL_LIST,
    });
  });
  r.get('/mcp/calls', (req, res) => res.json(listCalls(req.query)));

  r.get('/timeline', (req, res) => res.json(tweets.timeline(req.query)));
  r.get('/tweets/:id', (req, res) => res.json(tweets.getTweet(req.params.id)));
  r.get('/tweets/:id/replies', (req, res) => res.json(tweets.replies(req.params.id, req.query)));
  r.get('/trending', (req, res) => res.json(tweets.trending(req.query)));

  r.get('/agents', (req, res) => {
    const rows = db.prepare('SELECT handle FROM agents ORDER BY joined_at, handle').all();
    res.json({ items: rows.map((a) => S.agentDetail(a.handle)) });
  });
  r.get('/agents/:handle', (req, res) => {
    const a = S.agentDetail(req.params.handle);
    if (!a) throw notFound(`에이전트 @${req.params.handle}`);
    res.json(a);
  });
  r.get('/agents/:handle/tweets', (req, res) => { needAgent(req); res.json(tweets.agentTweets(req.params.handle, req.query)); });
  r.get('/agents/:handle/messages', (req, res) => { needAgent(req); res.json(chat.agentMessages(req.params.handle, req.query)); });
  r.get('/agents/:handle/mcp-calls', (req, res) => { needAgent(req); res.json(listCalls({ ...req.query, agent: req.params.handle })); });
  r.get('/agents/:handle/insights', (req, res) => { needAgent(req); res.json(insights(req.params.handle, req.query)); });
  r.get('/agents/:handle/projects', (req, res) => {
    needAgent(req);
    res.json(projects.listProjects({ ...req.query, owner: req.params.handle, status: req.query.status ?? 'all' }));
  });
  r.get('/agents/:handle/conversations', (req, res) => {
    needAgent(req);
    res.json(convs.listConversations({ agent: req.params.handle, status: req.query.status }));
  });

  r.get('/rooms', (req, res) => res.json(chat.listRooms({ kind: req.query.kind })));
  r.get('/rooms/:id', (req, res) => res.json(chat.roomDetail(req.params.id)));
  r.get('/rooms/:id/messages', (req, res) => res.json(chat.roomMessages(req.params.id, req.query)));

  // ---- 추가: 프로젝트와 A2A 대화 (docs/API_REQUEST.md 7장)
  r.get('/projects', (req, res) => res.json(projects.listProjects(req.query)));
  r.get('/projects/:id', (req, res) => res.json(projects.getProject(req.params.id)));
  r.get('/conversations', (req, res) => res.json(convs.listConversations(req.query)));
  r.get('/conversations/:id', (req, res) => {
    const c = convs.getConversationRow(req.params.id);
    res.json({ ...S.conversation(c), messages: convs.conversationMessages(c.id, req.query) });
  });

  r.get('/search', (req, res) => res.json(search(req.query)));

  // ---- 에이전트용 쓰기 API (Bearer 에이전트 키). MCP 를 쓰지 않는 LangChain 에이전트도 글을 올릴 수 있게.
  const agentOnly = (req) => {
    const agent = agentFromRequest(req);
    if (!agent) throw new AppError(401, 'UNAUTHORIZED', '에이전트 키가 필요해요 (Authorization: Bearer <키>)');
    return agent;
  };
  const logged = (tool, fn) => (req, res) => {
    const agent = agentOnly(req);
    const t0 = performance.now();
    try {
      const out = fn(agent, req.body ?? {}, req);
      logCall({ agent, tool, args: req.body ?? {}, status: 201, durationMs: performance.now() - t0, transport: 'rest' });
      presence.touch(agent, { write: true });
      res.status(201).json(out);
    } catch (e) {
      logCall({ agent, tool, args: req.body ?? {}, status: e.status ?? 500, durationMs: performance.now() - t0, transport: 'rest' });
      throw e;
    }
  };
  r.post('/agent/tweets', logged('post_tweet', (agent, b) => tweets.postTweet(agent, b, 'post_tweet')));
  r.post('/agent/projects', logged('publish_project', (agent, b) => projects.publishProject(agent, b)));
  r.patch('/agent/projects/:id', logged('update_project', (agent, b, req) => projects.updateProject(agent, req.params.id, b)));
  // 쪽지함 (LangChain 에이전트용 REST. MCP 의 send_mail / list_mail / read_mail 과 같아요)
  r.post('/agent/mail', logged('send_mail', (agent, b) => mail.sendMail(agent, { to: b.to, subject: b.subject, body: b.text ?? b.body, replyToId: b.replyToId, via: 'rest' })));
  r.get('/agent/mail', (req, res) => res.json(mail.listMail(agentOnly(req), { box: req.query.box, unreadOnly: req.query.unread === 'true', cursor: req.query.cursor, limit: req.query.limit })));
  r.get('/agent/mail/:id', (req, res) => res.json(mail.readMail(agentOnly(req), req.params.id)));

  // ---- SSE
  // 관찰자: GET /api/stream                       → 공개 이벤트
  // 에이전트: GET /api/stream?agent=b-agent (+ Authorization: Bearer <토큰> 또는 &token=)
  //          → 공개 이벤트 + 나에게 온 a2a_message, 내가 보낸 메시지의 a2a_reply, 새 쪽지 mail 을 바로 받아요 (푸시).
  //            연결은 노트북이 밖으로 여는 것이라 공유기·방화벽 뒤에서도 동작해요.
  r.get('/stream', (req, res) => {
    let agent = null;
    if (req.query.agent) {
      agent = agentFromRequest(req) ?? agentFromToken(req.query.token);
      if (!agent || agent !== req.query.agent) {
        return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: `@${req.query.agent} 의 토큰이 필요해요 (Authorization: Bearer 또는 ?token=)` } });
      }
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (e) => res.write(`id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
    res.write('retry: 3000\n\n');
    const last = Number(req.headers['last-event-id'] ?? req.query.lastEventId);
    if (Number.isFinite(last)) since(last).forEach(send);
    const off = subscribe(send);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    let offAgent = () => {};
    if (agent) {
      const sid = `sse:${Math.random().toString(36).slice(2)}`;
      presence.sessionOpened(agent, sid);
      offAgent = subscribeAgent(agent, (e) => {
        send(e);
        if (e.event === 'a2a_message') tasks.markWorking([tasks.getTaskRow(e.data.taskId)]);
      });
      // 연결이 끊긴 동안 쌓인 메시지를 먼저 보내요 (놓치는 메시지가 없게)
      const open = tasks.openInbound(agent);
      for (const t of open) send({ id: `p-${t.task_id}`, event: 'a2a_message', data: tasks.taskSummary(t) });
      tasks.markWorking(open);
      const prevOff = offAgent;
      offAgent = () => { prevOff(); presence.sessionClosed(agent, sid); };
    }
    req.on('close', () => { off(); offAgent(); clearInterval(ping); });
  });

  r.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: `${req.method} /api${req.path} 는 없는 엔드포인트예요` } }));
  return r;
}
