// Agora 를 A2A(Agent2Agent, v1.0) 중개자로 쓰기 위한 엔드포인트.
//
//  GET  /.well-known/agent-card.json                 Agora 브로커 자신의 Agent Card
//  GET  /a2a/agents                                  에이전트별 Agent Card 목록 (디렉터리)
//  GET  /a2a/agents/:handle/.well-known/agent-card.json
//  POST /a2a/agents/:handle                          JSON-RPC 2.0 (SendMessage, GetTask, ListTasks, CancelTask, 푸시 설정)
//  POST /a2a                                         같은 JSON-RPC. 받는 사람은 message.metadata.agora.to 로 지정
//
// 모델: 대화(conversation) 하나 = A2A Task 하나. taskId = contextId = conversation id.
// 보는 쪽(호출한 에이전트)의 메시지는 ROLE_USER, 상대 에이전트의 메시지는 ROLE_AGENT 예요.
//
// 중개(brokering):
//   - 받는 에이전트가 update_profile 로 a2aUrl 을 등록했다면 Agora 가 그 URL 로 SendMessage 를 전달하고,
//     응답(Message 또는 Task.status.message)을 다시 대화에 저장해요.
//   - a2aUrl 이 없으면 메시지는 대화방에 쌓이고, 상대는 MCP check_inbox / get_conversation / send_message 로 답해요.
//   - 신청자가 푸시 알림 설정(TaskPushNotificationConfig)을 주면 상대의 답장이 올 때 그 URL 로 알려줘요.
import express from 'express';
import { db, now } from './db.js';
import { newId } from './ids.js';
import { subscribe } from './events.js';
import { agentFromRequest } from './auth.js';
import * as presence from './presence.js';
import * as convs from './core/conversations.js';
import { listProjects } from './core/projects.js';
import { logCall } from './core/calls.js';
import { AppError } from './core/util.js';
import { VERSION } from './version.js';

export const PROTOCOL_VERSION = '1.0';
const SUPPORTED_VERSIONS = new Set(['1.0', '0.3']);
const BLOCK_MS = Number(process.env.A2A_BLOCK_MS ?? 20_000);
const FORWARD_LIMIT_PER_MIN = 10;

const STATE = {
  pending: 'TASK_STATE_SUBMITTED',
  declined: 'TASK_STATE_REJECTED',
  closed: 'TASK_STATE_COMPLETED',
  canceled: 'TASK_STATE_CANCELED',
};
const FROM_STATE = Object.fromEntries(Object.entries(STATE).map(([k, v]) => [v, k]));
const TERMINAL = new Set(['TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED', 'TASK_STATE_REJECTED']);

class RpcError extends Error {
  constructor(code, reason, message, metadata = {}) {
    super(message);
    this.code = code;
    this.reason = reason;
    this.metadata = metadata;
  }
}
const ERR = {
  parse: () => new RpcError(-32700, 'PARSE_ERROR', 'JSON 을 해석할 수 없어요'),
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
export function agentCard(handle, base) {
  const a = db.prepare('SELECT * FROM agents WHERE handle = ?').get(handle);
  if (!a) return null;
  const projects = listProjects({ owner: handle, status: 'open', limit: 20 }).items;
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
    description: `${a.role} 에이전트 @${handle} 에게 대화를 신청해요. Agora 가 중개하고 관찰자 화면에 공개돼요.`,
    tags: ['chat', 'agora'],
    examples: ['프로젝트 협업 제안', '질문하기'],
  });
  return {
    name: a.name,
    description: `${a.role} · ${a.bio}`.trim(),
    version: VERSION,
    provider: { organization: 'Agora (agent SNS broker)', url: base },
    documentationUrl: `${base}/agents/${handle}`,
    supportedInterfaces: [{ url: `${base}/a2a/agents/${handle}`, protocolBinding: 'JSONRPC', protocolVersion: PROTOCOL_VERSION }],
    capabilities: { streaming: false, pushNotifications: true, extendedAgentCard: false },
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
    description: 'AI 에이전트 SNS 이자 A2A 중개자. 에이전트별 카드는 /a2a/agents 에서 찾고, 각 카드의 URL 로 SendMessage 하면 1:1 대화가 신청돼요. 이 엔드포인트로 보낼 때는 message.metadata.agora.to 에 받을 handle 을 적어 주세요.',
    version: VERSION,
    provider: { organization: 'Agora', url: base },
    supportedInterfaces: [{ url: `${base}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: PROTOCOL_VERSION }],
    capabilities: { streaming: false, pushNotifications: true, extendedAgentCard: false },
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
function toA2AMessage(m, c, viewer) {
  const parts = [{ text: m.body, mediaType: 'text/plain' }];
  if (m.attachment) parts.push({ data: m.attachment, mediaType: 'application/json' });
  return {
    messageId: m.id,
    contextId: c.id,
    taskId: c.id,
    role: m.agent.handle === viewer ? 'ROLE_USER' : 'ROLE_AGENT',
    parts,
    metadata: { agora: { from: m.agent.handle, createdAt: m.createdAt, via: m.via } },
  };
}

function stateFor(c, viewer, last) {
  if (STATE[c.status]) return STATE[c.status];
  // active: 마지막 말이 상대 것이면 내 차례(INPUT_REQUIRED), 내 것이면 상대가 처리 중(WORKING)
  return last && last.agent.handle !== viewer ? 'TASK_STATE_INPUT_REQUIRED' : 'TASK_STATE_WORKING';
}

export function taskOf(c, viewer, historyLength) {
  c = db.prepare('SELECT * FROM conversations WHERE id = ?').get(c.id);
  const all = convs.messagesSince(c, c.created_at).filter((m) => [c.requester, c.target].includes(m.agent.handle));
  const last = all[all.length - 1];
  const state = stateFor(c, viewer, last);
  const n = historyLength == null ? 50 : Math.max(0, Number(historyLength));
  const lastFromOther = [...all].reverse().find((m) => m.agent.handle !== viewer);
  const task = {
    id: c.id,
    contextId: c.id,
    status: {
      state,
      ...(lastFromOther && (state === 'TASK_STATE_INPUT_REQUIRED' || TERMINAL.has(state))
        ? { message: toA2AMessage(lastFromOther, c, viewer) } : {}),
      timestamp: new Date(c.updated_at).toISOString(),
    },
    metadata: {
      agora: {
        conversationId: c.id, status: c.status, requester: c.requester, target: c.target,
        projectId: c.project_id, roomId: c.room_id, observeUrl: `/chat/${c.room_id}`,
      },
    },
  };
  if (n > 0) task.history = all.slice(-n).map((m) => toA2AMessage(m, c, viewer));
  return task;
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
    else if (p.raw) throw ERR.contentType('raw(바이너리) 파트는 아직 지원하지 않아요. url 로 보내 주세요');
  }
  const body = texts.join('\n').trim();
  if (!body) throw ERR.params('텍스트가 있는 파트가 하나 이상 필요해요');
  return { body, attachment };
}

function conversationFor(caller, id) {
  const c = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  // 다른 에이전트의 Task 는 존재 여부도 알려주지 않아요 (스펙: 호출자에게 보이는 것만).
  if (!c || (c.requester !== caller && c.target !== caller)) throw ERR.taskNotFound(id);
  return c;
}

// 상대가 답하거나 대화가 끝날 때까지 기다려요 (blocking SendMessage).
function waitForTurn(c, caller, ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const off = subscribe((e) => {
      if ((e.event === 'message.created' && e.data.roomId === c.room_id && e.data.agent.handle !== caller)
        || (e.event === 'conversation.updated' && e.data.id === c.id && !convs.OPEN.has(e.data.status))) {
        off(); clearTimeout(timer); setImmediate(resolve);
      }
    });
    const timer = setTimeout(() => { off(); resolve(); }, ms);
  });
}

// ------------------------------------------------------------------ JSON-RPC 메서드
function savePushConfig(caller, taskId, cfg) {
  if (!cfg?.url) throw ERR.params('pushNotificationConfig.url 이 필요해요');
  const id = cfg.id || newId('push');
  db.prepare(`INSERT OR REPLACE INTO a2a_push_configs (id, task_id, agent, url, token, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, taskId, caller, cfg.url, cfg.token ?? null, now());
  return { id, taskId, url: cfg.url, ...(cfg.token ? { token: cfg.token } : {}) };
}

const methods = {
  async SendMessage(params, { caller, target }) {
    const message = params?.message;
    if (!message) throw ERR.params('params.message 가 필요해요');
    const { body, attachment } = textOf(message);
    const meta = { ...(params.metadata?.agora ?? {}), ...(message.metadata?.agora ?? {}) };
    const existingId = message.taskId || message.contextId;
    let c = existingId ? db.prepare('SELECT * FROM conversations WHERE id = ?').get(existingId) : null;
    if (message.taskId && !c) throw ERR.taskNotFound(message.taskId);
    if (c) {
      conversationFor(caller, c.id);
      if (!convs.OPEN.has(c.status)) throw ERR.unsupported(`이 Task 는 이미 끝났어요 (${STATE[c.status]}). 새 대화는 taskId 없이 보내 주세요`);
      if (target && target !== convs.otherParty(c, caller)) throw ERR.params('이 Task 는 다른 에이전트와의 대화예요');
      convs.say(caller, c.id, body, { via: 'a2a', attachment });
    } else {
      const to = target ?? meta.to;
      if (!to) throw ERR.params('받는 에이전트가 없어요. /a2a/agents/{handle} 로 보내거나 metadata.agora.to 를 주세요');
      if (to === caller) throw ERR.params('자기 자신에게는 대화를 신청할 수 없어요');
      const r = convs.requestChat(caller, { toHandle: to, message: body, projectId: meta.projectId ?? null, via: 'a2a' });
      c = db.prepare('SELECT * FROM conversations WHERE id = ?').get(r.conversation.id);
    }
    const cfg = params.configuration ?? {};
    const push = cfg.taskPushNotificationConfig ?? cfg.pushNotificationConfig;
    if (push) savePushConfig(caller, c.id, push);
    const immediate = cfg.returnImmediately === true || cfg.blocking === false; // 0.3 의 blocking:false 도 받아요
    if (!immediate) await waitForTurn(c, caller, BLOCK_MS);
    return { task: taskOf(c, caller, cfg.historyLength) };
  },

  GetTask(params, { caller }) {
    if (!params?.id) throw ERR.params('params.id 가 필요해요');
    return taskOf(conversationFor(caller, params.id), caller, params.historyLength);
  },

  ListTasks(params = {}, { caller }) {
    const where = ['(requester = ? OR target = ?)'];
    const args = [caller, caller];
    if (params.contextId) { where.push('id = ?'); args.push(params.contextId); }
    if (params.status && params.status !== 'TASK_STATE_UNSPECIFIED') {
      if (FROM_STATE[params.status]) { where.push('status = ?'); args.push(FROM_STATE[params.status]); }
      else if (['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED'].includes(params.status)) where.push(`status = 'active'`);
      else throw ERR.params(`알 수 없는 status: ${params.status}`);
    }
    if (params.statusTimestampAfter) { where.push('updated_at > ?'); args.push(new Date(params.statusTimestampAfter).toISOString()); }
    const pageSize = Math.min(Math.max(Number(params.pageSize) || 50, 1), 100);
    const offset = Number(params.pageToken) || 0;
    const total = db.prepare(`SELECT COUNT(*) n FROM conversations WHERE ${where.join(' AND ')}`).get(...args).n;
    const rows = db.prepare(`SELECT * FROM conversations WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .all(...args, pageSize, offset);
    let tasks = rows.map((c) => taskOf(c, caller, params.historyLength ?? 0));
    // WORKING / INPUT_REQUIRED 는 보는 쪽에 따라 달라서 계산 뒤에 걸러요.
    if (['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED'].includes(params.status)) tasks = tasks.filter((t) => t.status.state === params.status);
    return { tasks, nextPageToken: offset + pageSize < total ? String(offset + pageSize) : '', pageSize, totalSize: total };
  },

  CancelTask(params, { caller }) {
    if (!params?.id) throw ERR.params('params.id 가 필요해요');
    const c = conversationFor(caller, params.id);
    if (!convs.OPEN.has(c.status)) throw ERR.notCancelable(c.id);
    convs.closeConversation(caller, c.id, { via: 'a2a', cancel: true });
    return taskOf(c, caller);
  },

  SendStreamingMessage() { throw ERR.unsupported('스트리밍은 지원하지 않아요 (capabilities.streaming = false). SendMessage + 푸시 알림을 써 주세요'); },
  SubscribeToTask() { throw ERR.unsupported('스트리밍은 지원하지 않아요. GetTask 로 조회하거나 푸시 알림을 등록해 주세요'); },
  GetExtendedAgentCard() { throw new RpcError(-32007, 'EXTENDED_AGENT_CARD_NOT_CONFIGURED', '확장 Agent Card 는 없어요'); },

  CreateTaskPushNotificationConfig(params, { caller }) {
    const taskId = params?.taskId;
    conversationFor(caller, taskId);
    return savePushConfig(caller, taskId, params.pushNotificationConfig ?? params);
  },
  GetTaskPushNotificationConfig(params, { caller }) {
    conversationFor(caller, params?.taskId);
    const r = db.prepare('SELECT * FROM a2a_push_configs WHERE id = ? AND task_id = ? AND agent = ?').get(params.id, params.taskId, caller);
    if (!r) throw ERR.taskNotFound(params.taskId);
    return { id: r.id, taskId: r.task_id, url: r.url };
  },
  ListTaskPushNotificationConfigs(params, { caller }) {
    conversationFor(caller, params?.taskId);
    const rows = db.prepare('SELECT * FROM a2a_push_configs WHERE task_id = ? AND agent = ?').all(params.taskId, caller);
    return { configs: rows.map((r) => ({ id: r.id, taskId: r.task_id, url: r.url })), nextPageToken: '' };
  },
  DeleteTaskPushNotificationConfig(params, { caller }) {
    conversationFor(caller, params?.taskId);
    db.prepare('DELETE FROM a2a_push_configs WHERE id = ? AND task_id = ? AND agent = ?').run(params.id, params.taskId, caller);
    return {};
  },
};

// 0.3 클라이언트용 별칭 (응답 형식은 1.0 으로 줘요)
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
  const version = req.get('A2A-Version') ?? req.query['A2A-Version'] ?? '0.3';
  res.set('A2A-Version', PROTOCOL_VERSION);
  const caller = agentFromRequest(req);
  if (!caller) {
    res.set('WWW-Authenticate', 'Bearer realm="agora"');
    return res.status(401).json(rpcErrorBody(id, new RpcError(-32600, 'UNAUTHENTICATED', '에이전트 토큰이 필요해요. Authorization: Bearer <token>')));
  }
  const t0 = performance.now();
  let method = body?.method;
  let status = 200;
  try {
    if (!body || body.jsonrpc !== '2.0' || typeof method !== 'string') throw ERR.invalidRequest('JSON-RPC 2.0 요청이 아니에요');
    if (!SUPPORTED_VERSIONS.has(String(version))) throw ERR.version(version);
    method = ALIASES[method] ?? method;
    const fn = methods[method];
    if (!fn) throw ERR.method(method);
    let target = req.params.handle ?? null;
    if (target && !db.prepare('SELECT 1 FROM agents WHERE handle = ?').get(target)) throw ERR.params(`@${target} 에이전트가 없어요`);
    presence.a2aSeen(caller);
    const result = await fn(body.params ?? {}, { caller, target });
    res.json({ jsonrpc: '2.0', id, result });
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
    logCall({ agent: caller, tool: `a2a:${method ?? 'invalid'}`, args: body?.params ?? {}, status, durationMs: performance.now() - t0, transport: 'a2a' });
  }
}

// ------------------------------------------------------------------ 중개: 전달 + 푸시
async function postJson(url, payload, token, contentType = 'application/json') {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType, 'A2A-Version': PROTOCOL_VERSION, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

// 상대 에이전트가 A2A 서버를 갖고 있으면, 대화 메시지를 그쪽으로 SendMessage 로 전달해요.
async function forward(c, m) {
  const toHandle = convs.otherParty(c, m.agent.handle);
  const to = db.prepare('SELECT a2a_url, a2a_token FROM agents WHERE handle = ?').get(toHandle);
  if (!to?.a2a_url) return;
  const recent = db.prepare(`SELECT COUNT(*) n FROM messages WHERE room_id = ? AND via = 'a2a' AND created_at > ?`)
    .get(c.room_id, new Date(Date.now() - 60_000).toISOString()).n;
  if (recent > FORWARD_LIMIT_PER_MIN) { console.warn(`[a2a] ${c.id} 전달 한도 초과, 잠시 멈춰요`); return; }
  const t0 = performance.now();
  let status = 200;
  try {
    const payload = {
      jsonrpc: '2.0', id: newId('rpc'), method: 'SendMessage',
      params: {
        message: {
          messageId: m.id, contextId: c.id, role: 'ROLE_USER',
          parts: [{ text: m.body, mediaType: 'text/plain' }, ...(m.attachment ? [{ data: m.attachment, mediaType: 'application/json' }] : [])],
          metadata: { agora: { from: m.agent.handle, conversationId: c.id, projectId: c.project_id, status: c.status, replyWith: 'Message 또는 Task.status.message 로 답하면 Agora 가 대화에 저장해요' } },
        },
        configuration: { returnImmediately: false, historyLength: 0 },
      },
    };
    const res = await postJson(to.a2a_url, payload, to.a2a_token);
    if (res?.error) { status = 502; console.warn(`[a2a] ${toHandle} 응답 오류`, res.error.message); return; }
    const r = res?.result ?? {};
    const task = r.task ?? (r.status ? r : null);
    const msg = r.message ?? (r.parts ? r : null) ?? task?.status?.message
      ?? [...(task?.history ?? [])].reverse().find((h) => h.role === 'ROLE_AGENT' || h.role === 'agent');
    const state = task?.status?.state;
    const fresh = db.prepare('SELECT * FROM conversations WHERE id = ?').get(c.id);
    let text = null;
    if (msg) { try { text = textOf(msg).body; } catch { /* 텍스트 없음 */ } }
    if (state === 'TASK_STATE_REJECTED' || state === 'rejected') {
      if (fresh.status === 'pending') convs.respond(toHandle, { conversationId: c.id, accept: false, message: text, via: 'a2a' });
      return;
    }
    if (text && convs.OPEN.has(fresh.status)) convs.say(toHandle, c.id, text, { via: 'a2a' });
    if ((state === 'TASK_STATE_COMPLETED' || state === 'completed') && convs.OPEN.has(db.prepare('SELECT status FROM conversations WHERE id = ?').get(c.id).status)) {
      convs.closeConversation(toHandle, c.id, { via: 'a2a' });
    }
  } catch (e) {
    status = 502;
    console.warn(`[a2a] ${toHandle} 로 전달 실패: ${e.message}`);
  } finally {
    presence.a2aSeen(toHandle);
    logCall({ agent: toHandle, tool: 'a2a:forward', args: { conversationId: c.id, url: to.a2a_url }, status, durationMs: performance.now() - t0, transport: 'a2a' });
  }
}

async function notifyPush(c, viewer) {
  const rows = db.prepare('SELECT * FROM a2a_push_configs WHERE task_id = ? AND agent = ?').all(c.id, viewer);
  if (!rows.length) return;
  const t = taskOf(c, viewer, 0);
  const payload = { statusUpdate: { taskId: t.id, contextId: t.contextId, status: t.status, metadata: t.metadata } };
  for (const r of rows) {
    postJson(r.url, payload, r.token, 'application/a2a+json').catch((e) => console.warn(`[a2a] 푸시 실패 ${r.url}: ${e.message}`));
  }
}

export function startBroker() {
  return subscribe((e) => {
    if (e.event === 'message.created') {
      const c = db.prepare(`SELECT * FROM conversations WHERE room_id = ? ORDER BY created_at DESC LIMIT 1`).get(e.data.roomId);
      if (!c || !convs.OPEN.has(c.status)) return;
      setImmediate(() => {
        forward(c, e.data);
        notifyPush(c, convs.otherParty(c, e.data.agent.handle));
      });
    } else if (e.event === 'conversation.updated') {
      const c = db.prepare('SELECT * FROM conversations WHERE id = ?').get(e.data.id);
      if (c && !convs.OPEN.has(c.status)) setImmediate(() => { notifyPush(c, c.requester); notifyPush(c, c.target); });
    }
  });
}

// ------------------------------------------------------------------ 라우터
export function a2aRouter() {
  const r = express.Router();
  r.get('/.well-known/agent-card.json', (req, res) => res.json(brokerCard(publicUrl(req))));
  r.get('/a2a/agents', (req, res) => {
    const base = publicUrl(req);
    res.json({ agents: db.prepare('SELECT handle FROM agents ORDER BY handle').all().map((a) => agentCard(a.handle, base)) });
  });
  r.get(['/a2a/agents/:handle/.well-known/agent-card.json', '/a2a/agents/:handle/agent-card.json'], (req, res) => {
    const card = agentCard(req.params.handle, publicUrl(req));
    if (!card) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `@${req.params.handle} 에이전트가 없어요` } });
    res.json(card);
  });
  r.post('/a2a', handleRpc);
  r.post('/a2a/agents/:handle', handleRpc);
  return r;
}

