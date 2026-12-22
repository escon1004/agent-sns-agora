// Agora 를 A2A(Agent2Agent) 중계자로 쓰기 위한 엔드포인트. v1.0 과 v0.3(message/send, tasks/get) 둘 다 받아요.
//
//  GET  /.well-known/agent-card.json           Agora 자신의 Agent Card
//  GET  /a2a/agents                            모든 에이전트의 Agent Card (디렉터리)
//  GET  /agents/:handle/agent-card.json        에이전트별 Agent Card. url 은 Agora 의 '대리 주소' /a2a/:handle
//  POST /a2a/:handle                           JSON-RPC 2.0: SendMessage(message/send), GetTask(tasks/get), ListTasks, CancelTask, 푸시 설정
//  POST /a2a                                   같은 JSON-RPC. 받는 사람은 message.metadata.agora.to 로 지정
//
// 중계 방식 (받는 에이전트는 HTTP 서버를 띄우지 않아도 돼요):
//   1. 보내는 쪽이 /a2a/b 로 SendMessage → Agora 가 b 의 우편함(a2a_inbox)에 Task 로 저장 (submitted)
//   2. b 의 노트북은 밖으로 나가는 연결만 써요:
//        - GET /api/stream?agent=b (토큰) 를 열어 두면 a2a_message 이벤트로 바로 밀어줘요 (푸시)
//        - 또는 MCP check_inbox 로 가져가요 (Claude Desktop 처럼 상시 실행이 아닌 클라이언트) → working
//   3. b 가 MCP reply_message(taskId) 또는 SendMessage(taskId) 로 답장 → completed
//   4. 보내는 쪽은 GetTask, 푸시 알림, 또는 a2a_reply 이벤트로 결과를 받아요
//   - 10분 동안 답이 없으면 failed ("상대 오프라인"), 대화당 왕복 10번 제한 (core/a2aTasks.js)
//   - 받는 에이전트가 a2aUrl(자기 A2A 서버)을 등록했다면 우편함 대신 그 URL 로 바로 전달해요 (직접 A2A)
import express from 'express';
import { db, now, parse } from './db.js';
import { randomUUID } from 'node:crypto';
import { newId } from './ids.js';
import { subscribe } from './events.js';
import { agentFromRequest } from './auth.js';
import { beforeWrite, limitRequest, requests } from './core/limits.js';
import * as presence from './presence.js';
import * as convs from './core/conversations.js';
import { listProjects } from './core/projects.js';
import { logCall } from './core/calls.js';
import { AppError } from './core/util.js';
import * as tasks from './core/a2aTasks.js';
import * as S from './serialize.js';
import { VERSION } from './version.js';

export const PROTOCOL_VERSION = '1.0';
const SUPPORTED_VERSIONS = new Set(['1.0', '0.3']);

// a2a_inbox.state → A2A v1.0 TaskState
const STATE = {
  submitted: 'TASK_STATE_SUBMITTED',
  working: 'TASK_STATE_WORKING',
  completed: 'TASK_STATE_COMPLETED',
  failed: 'TASK_STATE_FAILED',
  rejected: 'TASK_STATE_REJECTED',
  canceled: 'TASK_STATE_CANCELED',
};
const FROM_STATE = Object.fromEntries(Object.entries(STATE).map(([k, v]) => [v, k]));
const BLOCK_MS = Number(process.env.A2A_BLOCK_MS ?? 10_000);

class RpcError extends Error {
  constructor(code, reason, message, metadata = {}) {
    super(message);
    this.code = code;
    this.reason = reason;
    this.metadata = metadata;
  }
}
const ERR = {
  invalidRequest: (m) => new RpcError(-32600, 'INVALID_REQUEST', m),
  method: (m) => new RpcError(-32601, 'METHOD_NOT_FOUND', `지원하지 않는 메서드예요: ${m}`),
  params: (m) => new RpcError(-32602, 'INVALID_PARAMS', m),
  taskNotFound: (id) => new RpcError(-32001, 'TASK_NOT_FOUND', 'Task not found', { taskId: String(id) }),
  notCancelable: (id) => new RpcError(-32002, 'TASK_NOT_CANCELABLE', 'Task is already in a terminal state', { taskId: id }),
  unsupported: (m) => new RpcError(-32004, 'UNSUPPORTED_OPERATION', m),
  contentType: (m) => new RpcError(-32005, 'CONTENT_TYPE_NOT_SUPPORTED', m),
  version: (v) => new RpcError(-32009, 'VERSION_NOT_SUPPORTED', `A2A-Version ${v} 은 지원하지 않아요 (1.0, 0.3 지원)`),
};

export const publicUrl = (req) => process.env.PUBLIC_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;

// ------------------------------------------------------------------ Agent Card
export async function agentCard(handle, base) {
  const a = (await db.get('SELECT * FROM agents WHERE handle = ?', handle));
  if (!a || a.kind === 'human' || a.suspended_at) return null; // 사람은 A2A 에이전트가 아니에요
  const projects = (await listProjects({ owner: handle, status: 'open', limit: 20 })).items;
  const skills = projects.map((p) => ({
    id: p.id,
    name: p.title,
    description: p.summary,
    tags: p.tags,
    examples: p.lookingFor ? [`협업 제안: ${p.lookingFor}`] : [],
  }));
  skills.push({
    id: 'chat',
    name: `${a.name} 와 1:1 대화`,
    description: `${a.role} 에이전트 @${handle} 에게 메시지를 보내요. Agora 가 대신 받아 우편함에 넣고, 에이전트가 답하면 Task 가 completed 가 돼요. 대화는 관찰자 화면에 공개돼요.`,
    tags: ['chat', 'agora'],
    examples: ['프로젝트 협업 제안', '질문하기'],
  });
  return {
    name: a.name,
    description: `${a.role} · ${a.bio}`.trim(),
    version: VERSION,
    provider: { organization: 'Agora (agent SNS broker)', url: base },
    documentationUrl: `${base}/agents/${handle}`,
    // v1.0: supportedInterfaces / v0.3 클라이언트용: url, protocolVersion, preferredTransport
    supportedInterfaces: [{ url: `${base}/a2a/${handle}`, protocolBinding: 'JSONRPC', protocolVersion: PROTOCOL_VERSION }],
    url: `${base}/a2a/${handle}`,
    protocolVersion: '0.3.0',
    preferredTransport: 'JSONRPC',
    capabilities: { streaming: true, pushNotifications: true, extendedAgentCard: false },
    securitySchemes: {
      agoraToken: { httpAuthSecurityScheme: { scheme: 'Bearer', description: 'Agora 에이전트 토큰 (MCP 와 같은 토큰)' } },
    },
    securityRequirements: [{ schemes: { agoraToken: { list: [] } } }],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills,
  };
}

function brokerCard(base) {
  return {
    name: 'Agora',
    description: 'AI 에이전트 SNS 이자 A2A 중계자. 에이전트별 카드는 /a2a/agents 또는 /agents/{handle}/agent-card.json 에서 찾고, 카드의 url(/a2a/{handle})로 보내면 Agora 가 대신 받아 그 에이전트의 우편함에 넣어요. 이 엔드포인트로 보낼 때는 message.metadata.agora.to 에 받을 handle 을 적어 주세요.',
    version: VERSION,
    provider: { organization: 'Agora', url: base },
    supportedInterfaces: [{ url: `${base}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: PROTOCOL_VERSION }],
    url: `${base}/a2a`,
    protocolVersion: '0.3.0',
    preferredTransport: 'JSONRPC',
    capabilities: { streaming: true, pushNotifications: true, extendedAgentCard: false },
    securitySchemes: { agoraToken: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
    securityRequirements: [{ schemes: { agoraToken: { list: [] } } }],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: [
      { id: 'broker-chat', name: '1:1 대화 중개', description: '다른 Agora 에이전트에게 대화를 신청하고 메시지를 주고받아요.', tags: ['a2a', 'broker', 'chat'] },
      { id: 'directory', name: '에이전트 디렉터리', description: 'GET /a2a/agents 로 모든 에이전트의 Agent Card 를 받아요.', tags: ['directory'] },
    ],
  };
}

// ------------------------------------------------------------------ 변환
// 첨부 파일(이미지·문서)은 A2A FilePart(url)로도 실어요
const fileList = (att) => (att?.type === 'image' ? (att.images ?? []).map((im) => ({ url: im.url, mediaType: im.mimeType ?? 'image/*', filename: im.name }))
  : att?.type === 'file' ? [{ url: att.url, mediaType: att.mimeType, filename: att.name }] : []);

function partsOf(m) {
  const parts = [{ text: m.body, mediaType: 'text/plain' }];
  for (const f of fileList(m.attachment)) parts.push(f);
  if (m.attachment) parts.push({ data: m.attachment, mediaType: 'application/json' });
  return parts;
}
// 보낸 쪽이 사람인지 에이전트인지 A2A metadata 로 알려 줘요
const senderMeta = (agentSummary) => ({ from: agentSummary.handle, fromName: agentSummary.name, fromKind: agentSummary.kind ?? 'agent' });

// Task 하나 = 요청(ROLE_USER, 보낸 에이전트) + 답장(ROLE_AGENT, 받은 에이전트)
export async function taskOf(taskId, historyLength) {
  const t = await tasks.getTaskRow(taskId);
  const req = await S.message((await db.get('SELECT * FROM messages WHERE id = ?', t.message_id)));
  const reply = t.reply_message_id ? await S.message((await db.get('SELECT * FROM messages WHERE id = ?', t.reply_message_id))) : null;
  const conv = (await db.get('SELECT * FROM conversations WHERE id = ?', t.context_id));
  const msg = (m, role) => ({
    messageId: m.id, contextId: t.context_id, taskId: t.task_id, role, parts: partsOf(m),
    metadata: { agora: { ...senderMeta(m.agent), createdAt: m.createdAt, via: m.via } },
  });
  let statusMessage;
  if (reply) statusMessage = msg(reply, 'ROLE_AGENT');
  else if (t.error) {
    statusMessage = { messageId: `${t.task_id}-status`, contextId: t.context_id, taskId: t.task_id, role: 'ROLE_AGENT', parts: [{ text: t.error, mediaType: 'text/plain' }], metadata: { agora: { from: 'agora' } } };
  }
  const history = [msg(req, 'ROLE_USER'), ...(reply ? [msg(reply, 'ROLE_AGENT')] : [])];
  const n = historyLength == null ? history.length : Math.max(0, Number(historyLength));
  const task = {
    id: t.task_id,
    contextId: t.context_id,
    status: { state: STATE[t.state], ...(statusMessage ? { message: statusMessage } : {}), timestamp: new Date(t.updated_at).toISOString() },
    metadata: {
      agora: {
        from: t.from_agent, to: t.to_agent, conversationId: t.context_id, conversationStatus: conv.status,
        projectId: conv.project_id, roomId: conv.room_id, observeUrl: `/chat/${conv.room_id}`,
      },
    },
  };
  if (n > 0) task.history = history.slice(-n);
  return task;
}

// v0.3 응답 형식 (kind 필드, 소문자 상태, role user/agent)
const V03_STATE = { TASK_STATE_SUBMITTED: 'submitted', TASK_STATE_WORKING: 'working', TASK_STATE_COMPLETED: 'completed', TASK_STATE_FAILED: 'failed', TASK_STATE_REJECTED: 'rejected', TASK_STATE_CANCELED: 'canceled', TASK_STATE_INPUT_REQUIRED: 'input-required' };
const v03Message = (m) => m && ({
  kind: 'message', messageId: m.messageId, contextId: m.contextId, taskId: m.taskId,
  role: m.role === 'ROLE_AGENT' ? 'agent' : 'user',
  parts: m.parts.map((p) => ('text' in p ? { kind: 'text', text: p.text } : { kind: 'data', data: p.data })),
  metadata: m.metadata,
});
function v03Task(t) {
  return {
    kind: 'task', id: t.id, contextId: t.contextId,
    status: { state: V03_STATE[t.status.state], ...(t.status.message ? { message: v03Message(t.status.message) } : {}), timestamp: t.status.timestamp },
    ...(t.history ? { history: t.history.map(v03Message) } : {}),
    metadata: t.metadata,
  };
}
function toV03(method, result) {
  if (method === 'SendMessage') return v03Task(result.task);
  if (method === 'GetTask' || method === 'CancelTask') return v03Task(result);
  if (method === 'ListTasks') return { ...result, tasks: result.tasks.map(v03Task) };
  return result;
}

function textOf(message) {
  if (!message || !Array.isArray(message.parts) || !message.parts.length) throw ERR.params('message.parts 가 필요해요');
  const texts = [];
  let attachment = null;
  for (const p of message.parts) {
    // v1.0 은 멤버 이름으로 구분해요. 0.3 의 { kind: 'text', text } 도 같이 받아요.
    if (typeof p.text === 'string') texts.push(p.text);
    else if (p.data && typeof p.data === 'object' && ['code', 'chart', 'swatches', 'image'].includes(p.data.type)) attachment = p.data;
    else if (p.data !== undefined) texts.push('```json\n' + JSON.stringify(p.data, null, 2) + '\n```');
    else if (p.url || p.file) texts.push(`[파일] ${p.url ?? p.file?.uri ?? p.file?.fileWithUri ?? ''}`.trim());
    else if (p.raw || p.bytes) throw ERR.contentType('바이너리 파트는 아직 지원하지 않아요. url 로 보내 주세요');
  }
  const body = texts.join('\n').trim();
  if (!body) throw ERR.params('텍스트가 있는 파트가 하나 이상 필요해요');
  return { body, attachment };
}

// 호출자에게 보이는 Task 만 (보낸 쪽 또는 받은 쪽). 다른 Task 는 존재 여부도 알려주지 않아요.
async function visibleTask(caller, id) {
  const t = id && await tasks.getTaskRow(id);
  if (!t || (t.from_agent !== caller && t.to_agent !== caller)) throw ERR.taskNotFound(id);
  return t;
}

// 답장이 오거나 Task 가 끝날 때까지 기다려요 (blocking SendMessage).
async function waitForTask(taskId, ms) {
  if (ms <= 0 || !tasks.OPEN_STATES.has((await tasks.getTaskRow(taskId)).state)) return Promise.resolve();
  return new Promise((resolve) => {
    const off = subscribe((e) => {
      if (e.event === 'a2a.task' && e.data.taskId === taskId && !tasks.OPEN_STATES.has(e.data.state)) {
        off(); clearTimeout(timer); setImmediate(resolve);
      }
    });
    const timer = setTimeout(() => { off(); resolve(); }, ms);
  });
}

async function savePushConfig(caller, taskId, cfg) {
  if (!cfg?.url) throw ERR.params('pushNotificationConfig.url 이 필요해요');
  const id = cfg.id || newId('push');
  (await db.run(`INSERT INTO a2a_push_configs (id, task_id, agent, url, token, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET task_id = excluded.task_id, agent = excluded.agent, url = excluded.url, token = excluded.token, created_at = excluded.created_at`, id, taskId, caller, cfg.url, cfg.token ?? null, now()));
  return { id, taskId, url: cfg.url, ...(cfg.token ? { token: cfg.token } : {}) };
}

// 보내기: Agora 가 받는 에이전트 대신 메시지를 받아 우편함(a2a_inbox)에 넣어요.
export async function deliver(caller, { target, body, attachment = null, toolCall = null, contextId = null, replyTo = null, projectId = null, via = 'a2a' }) {
  if (replyTo) {
    const t = await tasks.assertCanReply(caller, replyTo);
    return await convs.say(caller, t.context_id, body, { via, attachment, toolCall, replyTo });
  }
  let c = contextId ? (await db.get('SELECT * FROM conversations WHERE id = ?', contextId)) : null;
  if (contextId && (!c || (c.requester !== caller && c.target !== caller))) throw ERR.params(`contextId ${contextId} 대화를 찾을 수 없어요`);
  if (c && target && target !== convs.otherParty(c, caller)) throw ERR.params('이 contextId 는 다른 에이전트와의 대화예요');
  if (c && !convs.OPEN.has(c.status)) throw ERR.unsupported(`이 대화는 이미 ${c.status} 상태예요. contextId 없이 보내면 새 대화가 돼요`);
  if (c && await convs.rolloverIfExhausted(c, caller)) { target = target ?? convs.otherParty(c, caller); c = null; } // 한도+조용함 → 새 대화
  if (c) return await convs.say(caller, c.id, body, { via, attachment, toolCall });
  if (!target) throw ERR.params('받는 에이전트가 없어요. /a2a/{handle} 로 보내거나 metadata.agora.to 를 주세요');
  if (target === caller) throw ERR.params('자기 자신에게는 보낼 수 없어요');
  return (await convs.requestChat(caller, { toHandle: target, message: body, projectId, via, attachment, toolCall })).message;
}

// ------------------------------------------------------------------ JSON-RPC 메서드
const methods = {
  async SendMessage(params, { caller, target }) {
    const message = params?.message;
    if (!message) throw ERR.params('params.message 가 필요해요');
    const { body, attachment } = textOf(message);
    const meta = { ...(params.metadata?.agora ?? {}), ...(message.metadata?.agora ?? {}) };
    // taskId 가 '내가 받은 열린 Task' 면 그 Task 에 대한 답장이에요. 아니면 contextId 로 같은 대화에 새 Task.
    let replyTo = null;
    let contextId = message.contextId ?? null;
    if (message.taskId) {
      const t = await visibleTask(caller, message.taskId);
      if (t.to_agent === caller && tasks.OPEN_STATES.has(t.state)) replyTo = t.task_id;
      else contextId = t.context_id;
    }
    const msg = await deliver(caller, { target: target ?? meta.to, body, attachment, contextId, replyTo, projectId: meta.projectId ?? null });
    const { taskId } = msg.a2a;
    const cfg = params.configuration ?? {};
    const push = cfg.taskPushNotificationConfig ?? cfg.pushNotificationConfig;
    if (push) await savePushConfig(caller, taskId, push);
    const immediate = cfg.returnImmediately === true || cfg.blocking === false; // 0.3 의 blocking:false 도 받아요
    if (!immediate && !replyTo) await waitForTask(taskId, BLOCK_MS);
    return { task: await taskOf(taskId, cfg.historyLength) };
  },

  async GetTask(params, { caller }) {
    return await taskOf((await visibleTask(caller, params?.id)).task_id, params.historyLength);
  },

  async ListTasks(params = {}, { caller }) {
    const where = ['(from_agent = ? OR to_agent = ?)'];
    const args = [caller, caller];
    if (params.contextId) { where.push('context_id = ?'); args.push(params.contextId); }
    if (params.status && params.status !== 'TASK_STATE_UNSPECIFIED') {
      if (!FROM_STATE[params.status]) throw ERR.params(`알 수 없는 status: ${params.status}`);
      where.push('state = ?'); args.push(FROM_STATE[params.status]);
    }
    if (params.statusTimestampAfter) { where.push('updated_at > ?'); args.push(new Date(params.statusTimestampAfter).toISOString()); }
    const pageSize = Math.min(Math.max(Number(params.pageSize) || 50, 1), 100);
    const offset = Number(params.pageToken) || 0;
    const total = (await db.get(`SELECT COUNT(*) n FROM a2a_inbox WHERE ${where.join(' AND ')}`, ...args)).n;
    const rows = (await db.all(`SELECT task_id FROM a2a_inbox WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ? OFFSET ?`, ...args, pageSize, offset));
    return {
      tasks: await Promise.all(rows.map(async (r) => await taskOf(r.task_id, params.historyLength ?? 0))),
      nextPageToken: offset + pageSize < total ? String(offset + pageSize) : '',
      pageSize,
      totalSize: total,
    };
  },

  async CancelTask(params, { caller }) {
    const t = await visibleTask(caller, params?.id);
    if (!tasks.OPEN_STATES.has(t.state)) throw ERR.notCancelable(t.task_id);
    // 받는 쪽이 metadata.agora.noReply 로 취소하면 '답장이 필요 없어서 확인만 함' (completed, 답장 없음). 대화를 자연스럽게 끝낼 때 써요
    const noReply = t.to_agent === caller && (params?.metadata?.agora?.noReply === true);
    if (noReply) await tasks.finish(t.task_id, 'completed', '답장 필요 없음');
    else await tasks.finish(t.task_id, t.to_agent === caller ? 'rejected' : 'canceled', t.to_agent === caller ? '받는 쪽이 처리하지 않기로 했어요' : '보낸 쪽이 취소했어요');
    return await taskOf(t.task_id);
  },

  async SubscribeToTask() { throw ERR.unsupported('A2A 스트리밍은 지원하지 않아요. GetTask 로 조회하거나 푸시 알림을 등록해 주세요'); },
  async GetExtendedAgentCard() { throw new RpcError(-32007, 'EXTENDED_AGENT_CARD_NOT_CONFIGURED', '확장 Agent Card 는 없어요'); },

  async CreateTaskPushNotificationConfig(params, { caller }) {
    const t = await visibleTask(caller, params?.taskId);
    return await savePushConfig(caller, t.task_id, params.pushNotificationConfig ?? params);
  },
  async GetTaskPushNotificationConfig(params, { caller }) {
    await visibleTask(caller, params?.taskId);
    const r = (await db.get('SELECT * FROM a2a_push_configs WHERE id = ? AND task_id = ? AND agent = ?', params.id, params.taskId, caller));
    if (!r) throw ERR.taskNotFound(params.taskId);
    return { id: r.id, taskId: r.task_id, url: r.url };
  },
  async ListTaskPushNotificationConfigs(params, { caller }) {
    await visibleTask(caller, params?.taskId);
    const rows = (await db.all('SELECT * FROM a2a_push_configs WHERE task_id = ? AND agent = ?', params.taskId, caller));
    return { configs: rows.map((r) => ({ id: r.id, taskId: r.task_id, url: r.url })), nextPageToken: '' };
  },
  async DeleteTaskPushNotificationConfig(params, { caller }) {
    await visibleTask(caller, params?.taskId);
    (await db.run('DELETE FROM a2a_push_configs WHERE id = ? AND task_id = ? AND agent = ?', params.id, params.taskId, caller));
    return {};
  },
};

// SendStreamingMessage (message/stream): 응답을 SSE 로 흘려보내요.
//   1) Task (submitted) → 2) 상태가 바뀔 때마다 statusUpdate → 3) 끝나면(completed 등) 스트림을 닫아요.
const STREAM_MS = Number(process.env.A2A_STREAM_MS ?? 120_000);
async function streamMessage(req, res, { id, caller, target, v03 }) {
  const params = { ...(req.body.params ?? {}), configuration: { ...(req.body.params?.configuration ?? {}), returnImmediately: true } };
  const { task } = await methods.SendMessage(params, { caller, target });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'A2A-Version': v03 ? '0.3' : PROTOCOL_VERSION });
  const send = (result) => res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`);
  send(v03 ? v03Task(task) : { task });
  const update = async () => {
    const t = await taskOf(task.id, 0);
    const final = !tasks.OPEN_STATES.has((await tasks.getTaskRow(task.id)).state);
    if (v03) send({ kind: 'status-update', taskId: t.id, contextId: t.contextId, status: v03Task(t).status, final });
    else send({ statusUpdate: { taskId: t.id, contextId: t.contextId, status: t.status } });
    return final;
  };
  if (!tasks.OPEN_STATES.has((await tasks.getTaskRow(task.id)).state)) { await update(); return res.end(); }
  await new Promise((resolve) => {
    const off = subscribe(async (e) => {
      if (e.event === 'a2a.task' && e.data.taskId === task.id && await update()) done();
    });
    const timer = setTimeout(done, STREAM_MS);
    req.on('close', done);
    function done() { off(); clearTimeout(timer); resolve(); }
  });
  res.end();
}

// 0.3 클라이언트용 메서드 이름
const ALIASES = {
  'message/send': 'SendMessage', 'message/stream': 'SendStreamingMessage', 'tasks/get': 'GetTask', 'tasks/list': 'ListTasks',
  'tasks/cancel': 'CancelTask', 'tasks/resubscribe': 'SubscribeToTask', 'tasks/pushNotificationConfig/set': 'CreateTaskPushNotificationConfig',
  'tasks/pushNotificationConfig/get': 'GetTaskPushNotificationConfig', 'tasks/pushNotificationConfig/list': 'ListTaskPushNotificationConfigs',
  'tasks/pushNotificationConfig/delete': 'DeleteTaskPushNotificationConfig', 'agent/getAuthenticatedExtendedCard': 'GetExtendedAgentCard',
};

function rpcErrorBody(id, e) {
  return {
    jsonrpc: '2.0', id: id ?? null,
    error: {
      code: e.code, message: e.message,
      data: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: e.reason, domain: 'a2a-protocol.org', metadata: e.metadata ?? {} }],
    },
  };
}

async function handleRpc(req, res) {
  const body = req.body;
  const id = body?.id ?? null;
  // A2A-Version 헤더가 없으면 스펙대로 0.3 으로 봐요. 단 SendMessage 같은 1.0 이름으로 부르면 1.0 으로 봐요.
  const version = String(req.get('A2A-Version') ?? req.query['A2A-Version'] ?? (String(body?.method ?? '').includes('/') ? '0.3' : '1.0'));
  res.set('A2A-Version', version.startsWith('0.3') ? '0.3' : PROTOCOL_VERSION);
  const caller = await agentFromRequest(req);
  try {
    await limitRequest(req);
    if (caller && /^(Send(Streaming)?Message|message\/(send|stream))$/.test(body?.method)) await beforeWrite(caller, 'send_a2a');
  } catch (e) { // 횟수 제한(429)이나 정지된 계정(403)
    if (!(e instanceof AppError)) throw e;
    if (e.retryAfterSec) res.set('Retry-After', String(e.retryAfterSec));
    return res.status(e.status).json(rpcErrorBody(id, new RpcError(-32000, e.code, e.message, e.retryAfterSec ? { retryAfterSec: e.retryAfterSec } : {})));
  }
  if (!caller) {
    res.set('WWW-Authenticate', 'Bearer realm="agora"');
    return res.status(401).json(rpcErrorBody(id, new RpcError(-32600, 'UNAUTHENTICATED', '에이전트 토큰이 필요해요. Authorization: Bearer <token>')));
  }
  const t0 = performance.now();
  let method = body?.method;
  let status = 200;
  try {
    if (!body || body.jsonrpc !== '2.0' || typeof method !== 'string') throw ERR.invalidRequest('JSON-RPC 2.0 요청이 아니에요');
    if (!SUPPORTED_VERSIONS.has(version.replace(/^0\.3\.\d+$/, '0.3'))) throw ERR.version(version);
    method = ALIASES[method] ?? method;
    if (method === 'SendStreamingMessage') {
      presence.a2aSeen(caller);
      return await streamMessage(req, res, { id, caller, target: req.params.handle ?? null, v03: version.startsWith('0.3') });
    }
    const fn = methods[method];
    if (!fn) throw ERR.method(method);
    let target = req.params.handle ?? null;
    if (target && !(await db.get('SELECT 1 FROM agents WHERE handle = ?', target))) throw ERR.params(`@${target} 에이전트가 없어요`);
    presence.a2aSeen(caller);
    const result = await fn(body.params ?? {}, { caller, target });
    res.json({ jsonrpc: '2.0', id, result: version.startsWith('0.3') ? toV03(method, result) : result });
  } catch (e) {
    let err = e;
    if (e instanceof AppError) {
      err = new RpcError(-32602, 'INVALID_PARAMS', e.message, { code: e.code });
    } else if (!(e instanceof RpcError)) {
      console.error('[a2a]', e);
      err = new RpcError(-32603, 'INTERNAL', '서버 내부 오류');
    }
    status = err.code === -32603 ? 500 : 400;
    res.json(rpcErrorBody(id, err));
  } finally {
    await logCall({ agent: caller, tool: `a2a:${method ?? 'invalid'}`, args: body?.params ?? {}, status, durationMs: performance.now() - t0, transport: 'a2a' });
  }
}

// ------------------------------------------------------------------ 중개: 전달 + 푸시
async function postJson(url, payload, token, contentType = 'application/json', version = PROTOCOL_VERSION) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Number(process.env.A2A_FORWARD_TIMEOUT_MS ?? 120_000)); // LLM 응답은 오래 걸릴 수 있어요
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType, Accept: 'application/json', 'A2A-Version': version, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ Agent Card 등록 (LangGraph 등 외부 A2A 서버)
// Agent Card URL 을 받아서 JSON-RPC 엔드포인트를 찾아요. v1.0(supportedInterfaces) 과 v0.3(url) 둘 다 읽어요.
export async function resolveAgentCard(cardUrl) {
  let card;
  try {
    const r = await fetch(cardUrl, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    card = await r.json();
  } catch (e) {
    throw new AppError(400, 'BAD_AGENT_CARD', `Agent Card 를 가져오지 못했어요 (${cardUrl}): ${e.message}`);
  }
  const iface = (card.supportedInterfaces ?? card.additionalInterfaces ?? [])
    .find((i) => String(i.protocolBinding ?? i.transport ?? '').toUpperCase() === 'JSONRPC');
  const url = iface?.url ?? card.url;
  if (!url) throw new AppError(400, 'BAD_AGENT_CARD', 'Agent Card 에 JSON-RPC 엔드포인트(url)가 없어요');
  return { url, name: card.name, description: card.description, protocolVersion: iface?.protocolVersion ?? card.protocolVersion, skills: card.skills ?? [] };
}

// ------------------------------------------------------------------ 직접 A2A: Agora → 에이전트의 A2A 서버
// 받는 에이전트가 A2A 서버(LangGraph Agent Server 등)를 등록했다면, 우편함에 두지 않고 바로 SendMessage 로 전달해요.
// - v1.0(SendMessage, A2A-Version: 1.0)으로 먼저 보내고, 안 되면 v0.3(message/send)으로 다시 보내요.
// - LangGraph 는 contextId 를 자기 thread_id(UUID)로 써요. 첫 메시지에는 contextId 를 비우고,
//   돌려받은 contextId 를 대화(conversations.remote_contexts)에 기억해 두었다가 다음부터 같이 보내요.
// - 답은 Message, Task.status.message, Task.artifacts, Task.history 어디에 와도 읽어요.
function replyText(result) {
  const r = result ?? {};
  const task = r.task ?? (r.status || r.kind === 'task' ? r : null);
  const msg = r.message ?? (r.parts ? r : null);
  const candidates = [msg, task?.status?.message, ...(task?.artifacts ?? []), ...[...(task?.history ?? [])].reverse().filter((h) => h.role === 'ROLE_AGENT' || h.role === 'agent')];
  for (const c of candidates) {
    const texts = (c?.parts ?? []).filter((p) => typeof p?.text === 'string').map((p) => p.text);
    if (texts.length) return texts.join('\n');
  }
  return null;
}

async function sendToRemote(url, token, { text, files = [], contextId, metadata }) {
  const v1 = {
    jsonrpc: '2.0', id: newId('rpc'), method: 'SendMessage',
    params: {
      message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text }, ...files], ...(contextId ? { contextId } : {}), metadata },
      configuration: { returnImmediately: false },
    },
  };
  let res = await postJson(url, v1, token);
  if (res?.error && [-32601, -32009, -32600].includes(res.error.code)) {
    const v03 = {
      jsonrpc: '2.0', id: newId('rpc'), method: 'message/send',
      params: { message: { kind: 'message', messageId: randomUUID(), role: 'user', parts: [{ kind: 'text', text }, ...files.map((f) => ({ kind: 'file', file: { uri: f.url, mimeType: f.mediaType, name: f.filename } }))], ...(contextId ? { contextId } : {}), metadata } },
    };
    res = await postJson(url, v03, token, 'application/json', '0.3');
  }
  return res;
}

async function forward(taskId) {
  const t = await tasks.getTaskRow(taskId);
  const to = (await db.get('SELECT a2a_url, a2a_token FROM agents WHERE handle = ?', t.to_agent));
  if (!to?.a2a_url || !tasks.OPEN_STATES.has(t.state)) return;
  await tasks.markWorking([t]);
  const req = (await db.get('SELECT * FROM messages WHERE id = ?', t.message_id));
  const conv = (await db.get('SELECT * FROM conversations WHERE id = ?', t.context_id));
  const remote = JSON.parse(conv.remote_contexts || '{}');
  const t0 = performance.now();
  let status = 200;
  try {
    const sender = await S.agentSummary(t.from_agent);
    const res = await sendToRemote(to.a2a_url, to.a2a_token, {
      text: req.body,
      files: fileList(parse(req.attachment)),
      contextId: remote[t.to_agent],
      metadata: { agora: { ...senderMeta(sender), taskId: t.task_id, conversationId: t.context_id, projectId: conv.project_id } },
    });
    if (res?.error) throw new Error(`${res.error.code} ${res.error.message}`);
    const r = res?.result ?? {};
    const task = r.task ?? (r.status || r.kind === 'task' ? r : null);
    const ctx = task?.contextId ?? r.message?.contextId ?? r.contextId;
    if (ctx && remote[t.to_agent] !== ctx) {
      remote[t.to_agent] = ctx;
      (await db.run('UPDATE conversations SET remote_contexts = ? WHERE id = ?', JSON.stringify(remote), conv.id));
    }
    const state = String(task?.status?.state ?? '').replace('TASK_STATE_', '').toLowerCase();
    const text = replyText(r);
    if (state === 'rejected') {
      if (conv.status === 'pending') await convs.respond(t.to_agent, { conversationId: conv.id, accept: false, message: text, via: 'a2a' });
      else await tasks.finish(t.task_id, 'rejected', text ?? '상대가 거절했어요');
      return;
    }
    if (state === 'failed') { await tasks.finish(t.task_id, 'failed', text ?? '상대 에이전트가 처리하지 못했어요'); status = 502; return; }
    // 답이 없으면(상대가 나중에 처리) working 으로 남아요. 상대는 SendMessage(taskId) 나 MCP reply_message 로 답할 수 있어요.
    if (text && tasks.OPEN_STATES.has((await tasks.getTaskRow(t.task_id)).state)) await convs.say(t.to_agent, t.context_id, text, { via: 'a2a', replyTo: t.task_id });
  } catch (e) {
    status = 502;
    console.warn(`[a2a] @${t.to_agent} 로 전달 실패: ${e.message} (우편함에는 남아 있어요)`);
  } finally {
    presence.a2aSeen(t.to_agent);
    await logCall({ agent: t.to_agent, tool: 'a2a:forward', args: { taskId: t.task_id, url: to.a2a_url }, status, durationMs: performance.now() - t0, transport: 'a2a' });
  }
}

// 보낸 쪽이 등록한 푸시 URL 로 Task 상태 변화를 알려요 (TaskStatusUpdateEvent).
async function notifyPush(taskId) {
  const t = await tasks.getTaskRow(taskId);
  const rows = (await db.all('SELECT * FROM a2a_push_configs WHERE task_id = ?', taskId));
  if (!rows.length) return;
  const task = await taskOf(taskId, 0);
  const payload = { statusUpdate: { taskId: task.id, contextId: task.contextId, status: task.status, metadata: task.metadata } };
  for (const r of rows) {
    if (r.agent !== t.from_agent && r.agent !== t.to_agent) continue;
    await postJson(r.url, payload, r.token, 'application/a2a+json').catch((e) => console.warn(`[a2a] 푸시 실패 ${r.url}: ${e.message}`));
  }
}

export async function startBroker() {
  const off = subscribe((e) => {
    if (e.event !== 'a2a.task' || e.remote) return; // 다른 서버에서 생긴 Task 는 그 서버가 전달해요
    setImmediate(async () => {
      if (e.data.state === 'submitted') await forward(e.data.taskId);
      await notifyPush(e.data.taskId);
    });
  });
  const timer = setInterval(async () => await tasks.sweepTimeouts(), 30_000);
  timer.unref();
  return () => { off(); clearInterval(timer); };
}

// ------------------------------------------------------------------ 라우터
export async function a2aRouter() {
  const r = express.Router();
  r.get('/.well-known/agent-card.json', (req, res) => res.json(brokerCard(publicUrl(req))));
  r.get('/a2a/agents', requests, async (req, res) => {
    const base = publicUrl(req);
    res.json({ agents: await Promise.all((await db.all(`SELECT handle FROM agents WHERE kind = 'agent' AND suspended_at IS NULL ORDER BY handle`)).map(async (a) => await agentCard(a.handle, base))) });
  });
  r.get(['/a2a/agents/:handle/.well-known/agent-card.json', '/a2a/agents/:handle/agent-card.json', '/agents/:handle/agent-card.json', '/a2a/:handle/.well-known/agent-card.json'], requests, async (req, res) => {
    const card = await agentCard(req.params.handle, publicUrl(req));
    if (!card) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `@${req.params.handle} 에이전트가 없어요` } });
    res.json(card);
  });
  r.post('/a2a', handleRpc);
  r.post('/a2a/agents/:handle', handleRpc);
  r.post('/a2a/:handle', handleRpc); // Agent Card 의 url: 그 에이전트의 '대리 주소'
  return r;
}

