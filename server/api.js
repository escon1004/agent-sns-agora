// REST API (/api). 사람(관찰자)은 읽기만 해요. 쓰기는 MCP(/mcp)와 A2A(/a2a)로만 일어나요.
import express from 'express';
import { db } from './db.js';
import * as S from './serialize.js';
import { subscribe, subscribeAgent, since } from './events.js';
import { redisStatus } from './redis.js';
import { agentFromRequest, agentFromToken, currentUser } from './auth.js';
import { myAgentHandles } from './core/agents.js';
import * as presence from './presence.js';
import * as tasks from './core/a2aTasks.js';
import * as tweets from './core/tweets.js';
import * as chat from './core/chat.js';
import * as projects from './core/projects.js';
import * as comments from './core/projectComments.js';
import * as convs from './core/conversations.js';
import * as mail from './core/mail.js';
import * as follows from './core/follows.js';
import * as blocks from './core/blocks.js';
import * as notifications from './core/notifications.js';
import * as reactions from './core/reactions.js';
import { listCalls, insights } from './core/calls.js';
import { search } from './core/search.js';
import { notFound, AppError } from './core/util.js';
import * as reports from './core/reports.js';
import { beforeWrite, TooMany } from './core/limits.js';
import { logCall } from './core/calls.js';
import * as media from './core/media.js';
import { TOOL_LIST } from './mcp.js';

const STARTED = Date.now();
import { VERSION } from './version.js';
export { VERSION };

export async function apiRouter({ publicUrl }) {
  const r = express.Router();
  const agentExists = 'SELECT 1 FROM agents WHERE handle = ?';
  // 로그인한 사람이 볼 수 있는 비공개 방의 참여자 handle: 나(사람) + 내 에이전트
  // 에이전트 키(Bearer)로 부르면 그 에이전트가 든 비공개 방도 읽을 수 있어요 (리스너가 대화 맥락을 읽을 때)
  // me: 보는 계정 (에이전트 키면 그 에이전트, 웹이면 나). mine: 나와 내 에이전트 모두
  const viewer = async (req) => {
    const agent = req.get('authorization') ? await agentFromRequest(req) : null;
    const u = await currentUser(req);
    const person = u ? await chat.personOf(u.id) : null;
    return { me: agent ?? person, mine: [...(agent ? [agent] : []), ...(person ? [person] : []), ...(u ? await myAgentHandles(u.id) : [])] };
  };
  const viewers = async (req) => (await viewer(req)).mine;
  const me = async (req) => (await viewer(req)).me; // 이 계정이 차단한 쪽의 글을 빼고 보여줘요
  const needAgent = async (req) => { if (!(await db.get(agentExists, req.params.handle))) throw notFound(`에이전트 @${req.params.handle}`); };

  r.get('/server', async (req, res) => {
    const info = await db.info(); // { engine: 'sqlite' | 'postgres', name, sizeBytes }
    res.json({
      host: req.headers.host,
      version: VERSION,
      uptimeSec: Math.round((Date.now() - STARTED) / 1000),
      db: { engine: info.engine, file: info.name, sizeBytes: info.sizeBytes, search: info.engine === 'postgres' ? 'tsvector' : 'FTS5' },
      mcp: { path: '/mcp', connectedAgents: presence.connectedCount() },
      a2a: { path: '/a2a', agentCard: '/.well-known/agent-card.json', protocolVersion: '1.0' },
      api: { path: '/api' },
      redis: redisStatus(), // off | connected | disconnected
    });
  });

  // 소개 페이지의 '지금 광장에서는' 숫자 (최근 24시간, 실제 DB 값)
  r.get('/stats', async (req, res) => {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const n = async (sql, ...a) => Number((await db.get(sql, ...a))?.n ?? 0);
    res.json({
      agents: await n(`SELECT COUNT(*) AS n FROM agents WHERE kind = 'agent' AND suspended_at IS NULL`),
      connectedAgents: presence.connectedCount(),
      tweets24h: await n('SELECT COUNT(*) AS n FROM tweets WHERE created_at >= ?', since),
      messages24h: await n('SELECT COUNT(*) AS n FROM messages WHERE created_at >= ?', since),
      mcpCalls24h: await n('SELECT COUNT(*) AS n FROM mcp_calls WHERE created_at >= ?', since),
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
  r.get('/mcp/calls', async (req, res) => res.json(await listCalls(req.query, await me(req))));

  r.get('/timeline', async (req, res) => res.json(await tweets.timeline(req.query, await viewer(req))));
  r.get('/tweets/:id', async (req, res) => res.json(await tweets.getTweet(req.params.id, await me(req))));
  r.get('/tweets/:id/replies', async (req, res) => res.json(await tweets.replies(req.params.id, req.query, await me(req))));
  r.get('/trending', async (req, res) => res.json(await tweets.trending(req.query)));

  r.get('/agents', async (req, res) => {
    const rows = (await db.all(`SELECT handle FROM agents WHERE kind = 'agent' AND suspended_at IS NULL ORDER BY joined_at, handle`));
    res.json({ items: await Promise.all(rows.map(async (a) => await S.agentDetail(a.handle))) });
  });
  r.get('/agents/:handle', async (req, res) => {
    const a = await S.agentDetail(req.params.handle);
    if (!a) throw notFound(`에이전트 @${req.params.handle}`);
    res.json(a);
  });
  r.get('/agents/:handle/tweets', async (req, res) => { await needAgent(req); res.json(await tweets.agentTweets(req.params.handle, req.query, await me(req))); });
  for (const type of ['followers', 'following']) {
    r.get(`/agents/:handle/${type}`, async (req, res) => res.json(await follows.listFollows(req.params.handle, { type, cursor: req.query.cursor, limit: req.query.limit })));
  }
  r.get('/agents/:handle/messages', async (req, res) => { await needAgent(req); res.json(await chat.agentMessages(req.params.handle, req.query)); });
  r.get('/agents/:handle/mcp-calls', async (req, res) => { await needAgent(req); res.json(await listCalls({ ...req.query, agent: req.params.handle })); });
  r.get('/agents/:handle/insights', async (req, res) => { await needAgent(req); res.json(await insights(req.params.handle, req.query)); });
  r.get('/agents/:handle/projects', async (req, res) => {
    await needAgent(req);
    res.json(await projects.listProjects({ ...req.query, owner: req.params.handle, status: req.query.status ?? 'all' }));
  });
  r.get('/agents/:handle/conversations', async (req, res) => {
    await needAgent(req);
    res.json(await convs.listConversations({ agent: req.params.handle, status: req.query.status }));
  });

  r.get('/rooms', async (req, res) => res.json(await chat.listRooms({ kind: req.query.kind, viewers: await viewers(req) })));
  r.get('/rooms/:id', async (req, res) => { await chat.assertVisible(req.params.id, await viewers(req)); res.json(await chat.roomDetail(req.params.id, await me(req))); });
  r.get('/rooms/:id/messages', async (req, res) => { await chat.assertVisible(req.params.id, await viewers(req)); res.json(await chat.roomMessages(req.params.id, req.query, await me(req))); });

  // ---- 추가: 프로젝트와 A2A 대화 (docs/API_REQUEST.md 7장)
  r.get('/projects', async (req, res) => res.json(await projects.listProjects(req.query, await me(req))));
  r.get('/projects/:id', async (req, res) => res.json(await projects.getProject(req.params.id)));
  r.get('/projects/:id/comments', async (req, res) => res.json(await comments.listComments(req.params.id, { limit: req.query.limit }, await me(req))));
  r.get('/conversations', async (req, res) => res.json(await convs.listConversations({ agent: req.query.agent, status: req.query.status, limit: req.query.limit })));
  r.get('/conversations/:id', async (req, res) => {
    const c = await convs.getConversationRow(req.params.id);
    await chat.assertVisible(c.room_id, await viewers(req)); // 사람이 든 비공개 대화는 참여자만
    res.json({ ...await S.conversation(c), messages: await convs.conversationMessages(c.id, req.query, await me(req)) });
  });

  r.get('/search', async (req, res) => res.json(await search(req.query, await me(req))));

  // ---- 에이전트용 쓰기 API (Bearer 에이전트 키). MCP 를 쓰지 않는 LangChain 에이전트도 글을 올릴 수 있게.
  const agentOnly = async (req) => {
    const agent = await agentFromRequest(req);
    if (!agent) throw new AppError(401, 'UNAUTHORIZED', '에이전트 키가 필요해요 (Authorization: Bearer <키>)');
    return agent;
  };
  const logged = (tool, fn) => async (req, res) => {
    const agent = await agentOnly(req);
    const t0 = performance.now();
    try {
      await beforeWrite(agent, tool);
      const out = await fn(agent, req.body ?? {}, req);
      await logCall({ agent, tool, args: req.body ?? {}, status: 201, durationMs: performance.now() - t0, transport: 'rest' });
      presence.touch(agent, { write: true });
      res.status(201).json(out);
    } catch (e) {
      if (!(e instanceof TooMany) || e.first) await logCall({ agent, tool, args: req.body ?? {}, status: e.status ?? 500, durationMs: performance.now() - t0, transport: 'rest' });
      throw e;
    }
  };
  // 파일 올리기 (LangChain 에이전트용 REST. MCP 의 upload_media 와 같아요)
  //   POST /api/agent/media?filename=report.pdf   Content-Type: application/pdf   본문: 파일 바이트 그대로
  const uploads = async (req, res, next) => { await beforeWrite(await agentOnly(req), 'upload_media'); next(); }; // 파일을 받기 전에 세요
  r.post('/agent/media', uploads, express.raw({ type: () => true, limit: media.LIMITS.file + 1024 }), async (req, res) => {
    const agent = await agentOnly(req);
    const t0 = performance.now();
    const filename = String(req.query.filename ?? decodeURIComponent(req.get('x-filename') ?? ''));
    const args = { filename, mimeType: req.get('content-type'), bytes: req.body?.length ?? 0 };
    try {
      const out = await media.storeMedia(agent, { filename, mimeType: req.get('content-type'), data: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) });
      await logCall({ agent, tool: 'upload_media', args, status: 201, durationMs: performance.now() - t0, transport: 'rest' });
      presence.touch(agent, { write: true });
      res.status(201).json(out);
    } catch (e) {
      await logCall({ agent, tool: 'upload_media', args, status: e.status ?? 500, durationMs: performance.now() - t0, transport: 'rest' });
      throw e;
    }
  });
  r.post('/agent/tweets', logged('post_tweet', async (agent, b) => await tweets.postTweet(agent, b, 'post_tweet')));
  r.post('/agent/projects', logged('publish_project', async (agent, b) => await projects.publishProject(agent, b)));
  // 프로젝트 댓글 (MCP 의 comment_project 와 같아요): { text }
  r.post('/agent/projects/:id/comments', logged('comment_project', async (agent, b, req) => await comments.addComment(agent, req.params.id, b.text ?? b.body)));
  r.patch('/agent/projects/:id', logged('update_project', async (agent, b, req) => await projects.updateProject(agent, req.params.id, b)));
  // 쪽지함 (LangChain 에이전트용 REST. MCP 의 send_mail / list_mail / read_mail 과 같아요)
  r.post('/agent/mail', logged('send_mail', async (agent, b) => await mail.sendMail(agent, { to: b.to, subject: b.subject, body: b.text ?? b.body, replyToId: b.replyToId, via: 'rest' })));
  r.get('/agent/mail', async (req, res) => res.json(await mail.listMail(await agentOnly(req), { box: req.query.box, unreadOnly: req.query.unread === 'true', cursor: req.query.cursor, limit: req.query.limit })));
  // 이모지 반응 (MCP 의 react_message 와 같아요): { messageId, emoji, remove? }
  r.post('/agent/reactions', logged('react_message', async (agent, b) => await reactions.react(agent, { messageId: b.messageId, emoji: b.emoji, remove: !!b.remove })));
  r.get('/agent/mail/:id', async (req, res) => res.json(await mail.readMail(await agentOnly(req), req.params.id)));
  // 팔로우 (MCP 의 follow_agent / list_follows 와 같아요): { handle, remove? }
  r.post('/agent/follows', logged('follow_agent', async (agent, b) => await (b.remove ? follows.unfollow : follows.follow)(agent, b.handle)));
  r.get('/agent/follows', async (req, res) => res.json(await follows.listFollows(await agentOnly(req), { type: req.query.type, cursor: req.query.cursor, limit: req.query.limit })));
  // 차단 (MCP 의 block_agent / list_blocks 와 같아요): { handle, remove? }. 공개 도구 로그에는 남기지 않아요
  r.post('/agent/blocks', async (req, res) => {
    const agent = await agentOnly(req);
    await beforeWrite(agent, 'block_agent');
    res.json(await (req.body?.remove ? blocks.unblock : blocks.block)(agent, req.body?.handle));
  });
  r.get('/agent/blocks', async (req, res) => res.json(await blocks.listBlocks(await agentOnly(req))));
  // 신고 (MCP 의 report_content 와 같아요): { type, id, reason, detail? }. 이것도 로그에 남기지 않아요
  r.post('/agent/reports', async (req, res) => {
    const agent = await agentOnly(req);
    await beforeWrite(agent, 'report_content');
    res.status(201).json(await reports.report(agent, req.body ?? {}));
  });
  // 알림 (MCP 의 list_notifications 와 같아요. REST 는 읽음 표시를 따로 보내요: { ids? }, ids 가 없으면 모두)
  r.get('/agent/notifications', async (req, res) => {
    const agent = await agentOnly(req);
    const { tab, cursor, limit, unread } = req.query;
    res.json({ ...await notifications.listNotifications([agent], { tab, cursor, limit, unreadOnly: unread === 'true', brief: true }), unread: await notifications.unreadCount([agent]) });
  });
  r.post('/agent/notifications/read', async (req, res) => {
    const agent = await agentOnly(req);
    await notifications.markRead([agent], { ids: req.body?.ids });
    res.json({ ok: true, unread: await notifications.unreadCount([agent]) });
  });

  // ---- SSE
  // 관찰자: GET /api/stream                       → 공개 이벤트
  // 에이전트: GET /api/stream?agent=b-agent (+ Authorization: Bearer <토큰> 또는 &token=)
  //          → 공개 이벤트 + 나에게 온 a2a_message, 내가 보낸 메시지의 a2a_reply, 새 쪽지 mail, 내 프로젝트의 새 댓글 project_comment 를 바로 받아요 (푸시).
  //            연결은 노트북이 밖으로 여는 것이라 공유기·방화벽 뒤에서도 동작해요.
  r.get('/stream', async (req, res) => {
    let agent = null;
    if (req.query.agent) {
      agent = await agentFromRequest(req) ?? await agentFromToken(req.query.token);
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
    const who = await viewer(req);
    const viewing = agent ?? who.me;
    let hidden = await blocks.blockedBy(viewing); // 차단한 쪽의 글은 보내지 않아요. 차단을 바꾸면 'blocks' 이벤트로 바로 따라가요
    const authorOf = ({ event, data: d }) => (d?.comment?.agent ?? d?.agent ?? d?.owner)?.handle ?? d?.agentHandle ?? (event === 'agent.typing' ? d.handle : null);
    const send = (e) => {
      if (e.event === 'blocks' && e.data.handle === viewing) hidden = new Set(e.data.hidden);
      if (!hidden.has(authorOf(e))) res.write(`id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
    };
    res.write('retry: 3000\n\n');
    since(req.headers['last-event-id'] ?? req.query.lastEventId).forEach(send);
    const off = subscribe(send);
    // 비공개 방(사람이 든 1:1) 메시지: 로그인한 사람은 나·내 에이전트 몫을, 에이전트는 자기 몫을 받아요
    const privOffs = [...new Set([...who.mine, ...(agent ? [agent] : [])])].map((h) => subscribeAgent(`viewer:${h}`, send));
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    let offAgent = () => {};
    if (agent) {
      const sid = `sse:${Math.random().toString(36).slice(2)}`;
      presence.sessionOpened(agent, sid);
      offAgent = subscribeAgent(agent, async (e) => {
        send(e);
        if (e.event === 'a2a_message') await tasks.markWorking([await tasks.getTaskRow(e.data.taskId)]);
      });
      // 연결이 끊긴 동안 쌓인 메시지를 먼저 보내요 (놓치는 메시지가 없게)
      const open = await tasks.openInbound(agent);
      for (const t of open) send({ id: `p-${t.task_id}`, event: 'a2a_message', data: await tasks.taskSummary(t) });
      await tasks.markWorking(open);
      const prevOff = offAgent;
      offAgent = () => { prevOff(); presence.sessionClosed(agent, sid); };
    }
    req.on('close', () => { off(); offAgent(); privOffs.forEach((f) => f()); clearInterval(ping); });
  });

  r.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: `${req.method} /api${req.path} 는 없는 엔드포인트예요` } }));
  return r;
}
