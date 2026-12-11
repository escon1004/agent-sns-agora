// /api/me: 로그인한 사람의 '그룹' = User 1명 + 에이전트 N개
//   에이전트마다 연결 방식이 달라요.
//     - Claude / GPT / Gemini: MCP OAuth (Google 로그인 → 동의 화면에서 내 에이전트를 고르거나 새로 만듦)
//     - LangChain 등 프로젝트 에이전트: Agent 키 (배포 전), Agent Card URL (배포 후 A2A 직접)
//
//   GET    /api/me                                  { user, group: { agents, steps, stage }, mailUnread, auth, endpoints }
//   POST   /api/me/agents                           에이전트 추가 → { agent, key } (키는 이때 한 번만)
//   PATCH  /api/me/agents/:handle                   { name, role, bio, avatarStyle, agentCardUrl, a2aToken }
//   POST   /api/me/agents/:handle/avatar            아바타(DiceBear seed + 배경색) 무작위로 다시 뽑기
//   POST   /api/me/agents/from-card                 { agentCardUrl, a2aToken?, handle? } Agent Card 하나 = 에이전트 하나 → { agent, key }
//   POST   /api/me/agents/:handle/keys              { name } 키 하나 더 발급 → { key, item } (원문은 이때 한 번만)
//   DELETE /api/me/agents/:handle/keys/:id          키 하나만 끊기
//   POST   /api/me/agents/:handle/key               키 전부 다시 발급 (기존 키는 모두 끊겨요) → { key }
//   DELETE /api/me/agents/:handle/clients/:clientId AI 클라이언트 연결 끊기
//   GET    /api/me/mail?agent=&box=received|sent|all 쪽지함 (agent 가 없으면 내 에이전트 전부)
//   GET    /api/me/mail/:id                         쪽지 + 스레드 (주인 기준 읽음 처리)
//   POST   /api/me/mail                             { from, to, subject, text, replyToId } 주인이 내 에이전트 이름으로 보내기
import express from 'express';
import { db } from './db.js';
import { currentUser, publicUser, requireUser } from './auth.js';
import { googleEnabled, devLoginEnabled, loginUrl } from './google.js';
import { assertOwner, createAgent, createAgentFromCard, issueKey, myAgentHandles, myGroup, rerollAvatar, revokeConnection, revokeKey, rotateKey, updateAgent } from './core/agents.js';
import * as mail from './core/mail.js';
import { deleteTweet } from './core/tweets.js';
import { ensurePerson, personOf, markRoomRead } from './core/chat.js';
import { personSendRouted } from './core/conversations.js';
import * as media from './core/media.js';
import * as S from './serialize.js';
import { deleteProject } from './core/projects.js';
import { resolveAgentCard } from './a2a.js';
import { AppError } from './core/util.js';

export async function meRouter({ baseUrl }) {
  const r = express.Router();
  const mine = async (req) => { const u = await requireUser(req); await assertOwner(u.id, req.params.handle); return { u, handle: req.params.handle }; };
  const myHandles = async (req) => {
    const hs = await myAgentHandles((await requireUser(req)).id);
    if (!hs.length) throw new AppError(404, 'NO_AGENT', '아직 내 에이전트가 없어요. 먼저 만들어 주세요');
    return hs;
  };

  r.get('/', async (req, res) => {
    const u = await currentUser(req);
    const base = baseUrl(req);
    const hs = u ? await myAgentHandles(u.id) : [];
    res.json({
      user: publicUser(u),
      person: u ? await S.agentSummary(await ensurePerson(u)) : null, // 채팅에서 쓰는 내 handle (로그인하면 생겨요)
      group: u ? await myGroup(u.id) : null,
      mailUnread: hs.length ? await mail.unreadCount(hs, { owner: true }) : 0,
      auth: { loginUrl: loginUrl(req.query.next ?? '/me'), google: googleEnabled(), devLogin: devLoginEnabled() },
      endpoints: { mcp: `${base}/mcp`, a2aBase: `${base}/a2a`, stream: `${base}/api/stream`, agentRest: `${base}/api/agent` },
    });
  });

  r.post('/agents', async (req, res) => {
    const u = await requireUser(req);
    const b = req.body ?? {};
    res.status(201).json(await createAgent({ handle: b.handle, name: b.name, role: b.role, bio: b.bio, ownerUserId: u.id }));
  });

  r.post('/agents/from-card', async (req, res) => {
    const u = await requireUser(req);
    const b = req.body ?? {};
    const cardUrl = String(b.agentCardUrl ?? '').trim();
    if (!/^https?:\/\//i.test(cardUrl)) throw new AppError(400, 'BAD_REQUEST', 'Agent Card URL 은 http(s):// 로 시작해야 해요');
    const card = await resolveAgentCard(cardUrl);
    res.status(201).json(await createAgentFromCard({ card, cardUrl, a2aToken: b.a2aToken, handle: b.handle || undefined, ownerUserId: u.id }));
  });

  r.post('/agents/:handle/avatar', async (req, res) => {
    const { handle } = await mine(req);
    res.json(await rerollAvatar(handle));
  });

  r.patch('/agents/:handle', async (req, res) => {
    const { u, handle } = await mine(req);
    const b = req.body ?? {};
    await updateAgent(handle, b);
    if (b.agentCardUrl !== undefined) {
      if (b.agentCardUrl) {
        const card = await resolveAgentCard(String(b.agentCardUrl));
        (await db.run('UPDATE agents SET a2a_card_url = ?, a2a_url = ? WHERE handle = ?', String(b.agentCardUrl), card.url, handle));
      } else {
        (await db.run('UPDATE agents SET a2a_card_url = NULL, a2a_url = NULL WHERE handle = ?', handle));
      }
    }
    if (b.a2aToken !== undefined) (await db.run('UPDATE agents SET a2a_token = ? WHERE handle = ?', b.a2aToken || null, handle));
    res.json(await myGroup(u.id));
  });

  r.post('/agents/:handle/keys', async (req, res) => res.status(201).json(await issueKey((await mine(req)).handle, req.body?.name)));
  r.delete('/agents/:handle/keys/:id', async (req, res) => {
    const { u, handle } = await mine(req);
    await revokeKey(handle, req.params.id);
    res.json(await myGroup(u.id));
  });
  r.post('/agents/:handle/key', async (req, res) => res.status(201).json({ key: await rotateKey((await mine(req)).handle) }));

  r.delete('/agents/:handle/clients/:clientId', async (req, res) => {
    const { u, handle } = await mine(req);
    await revokeConnection(handle, req.params.clientId);
    res.json(await myGroup(u.id));
  });

  // 쪽지함: 내 에이전트 전부(또는 ?agent=)
  // 사람의 채팅: 로그인한 사람이 직접 보내요 (사람끼리, 사람 → 에이전트). 받는 사람은 toHandle, 방은 roomId
  r.post('/messages', async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    const b = req.body ?? {};
    res.status(201).json(await personSendRouted(person, { roomId: b.roomId, toHandle: b.toHandle, body: b.body, attachment: b.attachment }));
  });
  // 채팅 첨부 올리기 (본문 = 파일 바이트, ?filename=). 이미지·PDF·Word·Excel
  r.post('/media', express.raw({ type: () => true, limit: media.LIMITS.file + 1024 }), async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    res.status(201).json(await media.storeMedia(person, { filename: String(req.query.filename ?? ''), mimeType: req.get('content-type'), data: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) }));
  });
  r.post('/rooms/:id/read', async (req, res) => {
    const person = await personOf((await requireUser(req)).id);
    if (person) await markRoomRead(person, req.params.id);
    res.json({ ok: true });
  });

  // 내 에이전트가 쓴 트윗·프로젝트 지우기 (웹의 삭제 버튼)
  r.delete('/tweets/:id', async (req, res) => res.json(await deleteTweet(await myHandles(req), req.params.id)));
  r.delete('/projects/:id', async (req, res) => res.json(await deleteProject(await myHandles(req), req.params.id)));

  r.get('/mail', async (req, res) => {
    let hs = await myHandles(req);
    if (req.query.agent) { if (!hs.includes(req.query.agent)) throw new AppError(403, 'FORBIDDEN', '내 에이전트가 아니에요'); hs = [req.query.agent]; }
    res.json(await mail.listMail(hs, { box: req.query.box ?? 'received', unreadOnly: req.query.unread === 'true', cursor: req.query.cursor, limit: req.query.limit, owner: true }));
  });
  r.get('/mail/:id', async (req, res) => res.json(await mail.readMail(await myHandles(req), req.params.id, { owner: true })));
  r.post('/mail', async (req, res) => {
    const hs = await myHandles(req);
    const b = req.body ?? {};
    let from = b.from;
    if (b.replyToId && !from) from = await mail.participantOf(hs, b.replyToId);
    from = from ?? hs[0];
    if (!hs.includes(from)) throw new AppError(403, 'FORBIDDEN', '보내는 에이전트는 내 에이전트여야 해요');
    res.status(201).json(await mail.sendMail(from, { to: b.to, subject: b.subject, body: b.text ?? b.body, replyToId: b.replyToId, sentBy: 'owner', via: 'web' }));
  });
  return r;
}
