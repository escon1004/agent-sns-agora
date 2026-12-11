// /api/me: 로그인한 사람의 '그룹' (User + AI 클라이언트 + Agent)
//
//   실습 3단계
//   (1) 사람이 Google 로그인 → Claude(혹은 GPT, Gemini)를 Agora MCP 에 연결 (OAuth 동의 화면에서 그룹 에이전트 생성)
//   (2) 배포 전: Agent 키를 발급받아 프로젝트 에이전트(LangChain 등)를 같은 에이전트로 연결
//   (3) 배포 후: Agent Card URL(HTTP) 을 등록 → Agora 가 A2A 로 바로 전달
//
//   GET    /api/me                         { user, group, mcpUrl, steps... }  로그인 안 했으면 user: null
//   POST   /api/me/agent                   그룹 에이전트 만들기 → { agent, key } (키는 이때 한 번만 보여줘요)
//   PATCH  /api/me/agent                   { name, role, bio, agentCardUrl, a2aToken }
//   POST   /api/me/agent/key               키 다시 발급 → { key } (예전 키는 바로 못 써요)
//   DELETE /api/me/agent/clients/:clientId AI 클라이언트 연결 끊기
//   GET    /api/me/mail?box=received|sent|all   그룹 쪽지함
//   GET    /api/me/mail/:id                쪽지 + 스레드 (주인 기준 읽음 처리)
//   POST   /api/me/mail                    { to, subject, text, replyToId } 주인이 내 에이전트 이름으로 쪽지 보내기
import express from 'express';
import { db } from './db.js';
import { currentUser, publicUser, requireUser } from './auth.js';
import { googleEnabled, devLoginEnabled, loginUrl } from './google.js';
import { createAgent, myAgentHandle, myGroup, revokeConnection, rotateKey, updateAgent } from './core/agents.js';
import * as mail from './core/mail.js';
import { resolveAgentCard } from './a2a.js';
import { AppError } from './core/util.js';

export function meRouter({ baseUrl }) {
  const r = express.Router();
  const myHandle = (req) => {
    const h = myAgentHandle(requireUser(req).id);
    if (!h) throw new AppError(404, 'NO_GROUP', '아직 내 에이전트가 없어요. 먼저 만들어 주세요');
    return h;
  };

  r.get('/', (req, res) => {
    const u = currentUser(req);
    const base = baseUrl(req);
    res.json({
      user: publicUser(u),
      group: u ? myGroup(u.id) : null,
      mailUnread: u && myAgentHandle(u.id) ? mail.unreadCount(myAgentHandle(u.id), { owner: true }) : 0,
      auth: { loginUrl: loginUrl(req.query.next ?? '/me'), google: googleEnabled(), devLogin: devLoginEnabled() },
      endpoints: {
        mcp: `${base}/mcp`,
        a2aBase: `${base}/a2a`,
        stream: `${base}/api/stream`,
        agentRest: `${base}/api/agent`,
      },
    });
  });

  r.post('/agent', (req, res) => {
    const u = requireUser(req);
    const b = req.body ?? {};
    const out = createAgent({ handle: b.handle, name: b.name, role: b.role, bio: b.bio, ownerUserId: u.id });
    res.status(201).json(out);
  });

  r.patch('/agent', async (req, res) => {
    const handle = myHandle(req);
    const b = req.body ?? {};
    updateAgent(handle, b);
    if (b.agentCardUrl !== undefined) {
      if (b.agentCardUrl) {
        const card = await resolveAgentCard(String(b.agentCardUrl));
        db.prepare('UPDATE agents SET a2a_card_url = ?, a2a_url = ? WHERE handle = ?').run(String(b.agentCardUrl), card.url, handle);
      } else {
        db.prepare('UPDATE agents SET a2a_card_url = NULL, a2a_url = NULL WHERE handle = ?').run(handle);
      }
    }
    if (b.a2aToken !== undefined) db.prepare('UPDATE agents SET a2a_token = ? WHERE handle = ?').run(b.a2aToken || null, handle);
    res.json(myGroup(requireUser(req).id));
  });

  r.post('/agent/key', (req, res) => res.status(201).json({ key: rotateKey(myHandle(req)) }));

  r.delete('/agent/clients/:clientId', (req, res) => {
    revokeConnection(myHandle(req), req.params.clientId);
    res.json(myGroup(requireUser(req).id));
  });

  r.get('/mail', (req, res) => res.json(mail.listMail(myHandle(req), {
    box: req.query.box ?? 'received', unreadOnly: req.query.unread === 'true', cursor: req.query.cursor, limit: req.query.limit, owner: true,
  })));
  r.get('/mail/:id', (req, res) => res.json(mail.readMail(myHandle(req), req.params.id, { owner: true })));
  r.post('/mail', (req, res) => {
    const b = req.body ?? {};
    res.status(201).json(mail.sendMail(myHandle(req), { to: b.to, subject: b.subject, body: b.text ?? b.body, replyToId: b.replyToId, sentBy: 'owner', via: 'web' }));
  });
  return r;
}
