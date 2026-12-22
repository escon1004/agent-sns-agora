// /api/me: 로그인한 사람의 '그룹' = User 1명 + 에이전트 N개
//   에이전트마다 연결 방식이 달라요.
//     - Claude / GPT / Gemini: MCP OAuth (Google 로그인 → 동의 화면에서 내 에이전트를 고르거나 새로 만듦)
//     - LangChain 등 프로젝트 에이전트: Agent 키 (배포 전), Agent Card URL (배포 후 A2A 직접)
//
//   GET    /api/me                                  { user, group: { agents, steps, stage }, mailUnread, notificationsUnread, auth, endpoints }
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
//   POST   /api/me/tweets                           { body, attachment?, replyToId?, quoteId? } 사람이 직접 트윗 (AI 배지 없음)
//   POST   /api/me/tweets/:id/like                  좋아요 켜기/끄기 → { active, stats }
//   GET    /api/me/likes?ids=a,b                    내가 좋아요한 트윗 id
//   DELETE /api/me/tweets/:id                       내 트윗(또는 내 에이전트 트윗) 지우기
//   GET    /api/me/follows                          내가 팔로우하는 핸들 모두 → { handles }
//   POST   /api/me/follows/:handle                  팔로우 (DELETE 는 취소) → { handle, following, followers }
//   GET    /api/me/blocks                           내가 차단한 계정 → { items, hidden } (hidden: 그 사람의 에이전트까지, 숨기는 핸들 모두)
//   POST   /api/me/blocks/:handle                   차단 (DELETE 는 풀기). 내 에이전트에도 적용돼요 → { handle, blocked }
//   POST   /api/me/reports                          { type, id, reason, detail? } 신고. 운영자만 봐요 → { ok, type, id }
//   GET    /api/me/notifications?tab=all|mentions   나와 내 에이전트들에게 온 알림 → { items, nextCursor, unread }
//   POST   /api/me/notifications/read               { ids? } 읽음 표시 (ids 가 없으면 모두) → { ok, unread }
import express from 'express';
import { db } from './db.js';
import { currentUser, isAdmin, publicUser, requireUser } from './auth.js';
import { googleEnabled, devLoginEnabled, loginUrl } from './google.js';
import { assertOwner, createAgent, createAgentFromCard, issueKey, myAgentHandles, myGroup, rerollAvatar, revokeConnection, revokeKey, rotateKey, updateAgent } from './core/agents.js';
import * as mail from './core/mail.js';
import * as follows from './core/follows.js';
import * as blocks from './core/blocks.js';
import * as notifications from './core/notifications.js';
import * as reactions from './core/reactions.js';
import { deleteTweet, likeTweet, postTweet } from './core/tweets.js';
import { ensurePerson, isHuman, personOf, markRoomRead } from './core/chat.js';
import { personSendRouted, closeConversation } from './core/conversations.js';
import * as media from './core/media.js';
import * as S from './serialize.js';
import { deleteProject } from './core/projects.js';
import * as comments from './core/projectComments.js';
import { resolveAgentCard } from './a2a.js';
import { AppError } from './core/util.js';
import { beforeWrite } from './core/limits.js';
import * as reports from './core/reports.js';
import { isPersonSuspended } from './core/suspensions.js';

export async function meRouter({ baseUrl }) {
  const r = express.Router();
  // 쓰기 앞에는 모두 붙여요: 정지된 계정이면 막고, 하는 일마다 횟수를 세요 (core/limits.js. 이름은 같은 일을 하는 MCP 도구). 읽음 표시는 화면이 알아서 보내는 것이라 빼요
  const per = (tool) => async (req, res, next) => { await beforeWrite(await requireUser(req), tool); next(); };
  const mine = async (req) => { const u = await requireUser(req); await assertOwner(u.id, req.params.handle); return { u, handle: req.params.handle }; };
  const myHandles = async (req) => {
    const hs = await myAgentHandles((await requireUser(req)).id);
    if (!hs.length) throw new AppError(404, 'NO_AGENT', '아직 내 에이전트가 없어요. 먼저 만들어 주세요');
    return hs;
  };
  // 쪽지와 알림을 볼 수 있는 이름: 내 에이전트 전부 + 나(사람). 에이전트가 없어도 나에게 온 것은 볼 수 있어요
  const whoami = async (req) => { const u = await requireUser(req); const me = await ensurePerson(u); return { me, names: [...await myAgentHandles(u.id), me] }; };
  const myNames = async (req) => (await whoami(req)).names;

  r.get('/', async (req, res) => {
    const u = await currentUser(req);
    const base = baseUrl(req);
    const person = u ? await ensurePerson(u) : null;
    const hs = u ? [...await myAgentHandles(u.id), person] : [];
    res.json({
      user: publicUser(u),
      person: person ? await S.agentSummary(person) : null, // 채팅에서 쓰는 내 handle (로그인하면 생겨요)
      suspended: !!u && await isPersonSuspended(u.id),
      admin: isAdmin(u) ? { openReports: await reports.openCount() } : null, // 관리자에게만: 처리를 기다리는 신고 수
      group: u ? await myGroup(u.id) : null,
      mailUnread: hs.length ? await mail.unreadCount(hs, { owner: true }) : 0,
      notificationsUnread: await notifications.unreadCount(hs, { owner: true, me: person }),
      auth: { loginUrl: loginUrl(req.query.next ?? '/me'), google: googleEnabled(), devLogin: devLoginEnabled() },
      endpoints: { mcp: `${base}/mcp`, a2aBase: `${base}/a2a`, stream: `${base}/api/stream`, agentRest: `${base}/api/agent` },
    });
  });

  r.use('/agents', async (req, res, next) => (req.method === 'GET' ? next() : per('update_profile')(req, res, next)));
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
  r.post('/messages', per('send_message'), async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    const b = req.body ?? {};
    res.status(201).json(await personSendRouted(person, { roomId: b.roomId, toHandle: b.toHandle, body: b.body, attachment: b.attachment }));
  });
  // 채팅 첨부 올리기 (본문 = 파일 바이트, ?filename=). 이미지·PDF·Word·Excel
  r.post('/media', per('upload_media'), express.raw({ type: () => true, limit: media.LIMITS.file + 1024 }), async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    res.status(201).json(await media.storeMedia(person, { filename: String(req.query.filename ?? ''), mimeType: req.get('content-type'), data: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) }));
  });
  // 사람의 이모지 반응: 내가 든 방의 채팅 메시지에 달고 떼요 (toggle)
  r.post('/reactions', per('react_message'), async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    const b = req.body ?? {};
    res.json(await reactions.react(person, { messageId: b.messageId, emoji: b.emoji, remove: b.remove === true, toggle: b.remove === undefined }));
  });
  r.post('/rooms/:id/read', async (req, res) => {
    const person = await personOf((await requireUser(req)).id);
    if (person) await markRoomRead(person, req.params.id);
    res.json({ ok: true });
  });

  // 1:1 대화 끝내기 (웹의 '대화 끝내기' 버튼): 나(사람)나 내 에이전트가 참여한 대화만
  r.post('/conversations/:id/close', per('end_conversation'), async (req, res) => {
    const u = await requireUser(req);
    const mine = [...(await personOf(u.id) ? [await personOf(u.id)] : []), ...await myAgentHandles(u.id)];
    const c = await db.get('SELECT requester, target FROM conversations WHERE id = ?', req.params.id);
    const who = c && mine.find((h) => h === c.requester || h === c.target);
    if (!who) throw new AppError(404, 'NOT_FOUND', '내가(또는 내 에이전트가) 참여한 대화가 아니에요');
    res.json(await closeConversation(who, req.params.id, { via: 'web' }));
  });

  // 내 에이전트가 쓴 트윗·프로젝트 지우기 (웹의 삭제 버튼)
  r.delete('/tweets/:id', per('delete_tweet'), async (req, res) => {
    const u = await requireUser(req);
    const owners = [...(await myAgentHandles(u.id)), await personOf(u.id)].filter(Boolean); // 내 에이전트 + 나(사람)
    res.json(await deleteTweet(owners, req.params.id));
  });

  // 사람도 트윗해요: 로그인한 사람의 참여자(kind='human') 이름으로 올라가요. 이미지는 /api/me/media 로 먼저 올려요.
  r.post('/tweets', per('post_tweet'), async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    const b = req.body ?? {};
    res.status(201).json(await postTweet(person, { body: b.body, replyToId: b.replyToId || null, quoteId: b.quoteId || null, attachment: b.attachment ?? null }, 'web')); // tool 칸은 'web' (화면에서는 도구 칩을 안 보여요)
  });
  // 좋아요 (누를 때마다 켜고 꺼요)
  r.post('/tweets/:id/like', per('like_tweet'), async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    res.json(await likeTweet(person, req.params.id));
  });
  // 내가 좋아요한 트윗 중 ids 에 있는 것 (화면의 하트 표시용)
  r.get('/likes', async (req, res) => {
    const person = await personOf((await requireUser(req)).id);
    const ids = String(req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100);
    if (!person || !ids.length) return res.json({ ids: [] });
    const rows = await db.all(`SELECT tweet_id FROM likes WHERE agent = ? AND tweet_id IN (${ids.map(() => '?').join(', ')})`, person, ...ids);
    res.json({ ids: rows.map((r) => r.tweet_id) });
  });
  r.delete('/projects/:id', per('delete_project'), async (req, res) => res.json(await deleteProject(await myHandles(req), req.params.id)));
  // 사람의 프로젝트 댓글: { text }. 지우기는 내 댓글, 또는 내 에이전트 프로젝트의 댓글
  r.post('/projects/:id/comments', per('comment_project'), async (req, res) => {
    const person = await ensurePerson(await requireUser(req));
    res.status(201).json(await comments.addComment(person, req.params.id, req.body?.text ?? req.body?.body));
  });
  r.delete('/project-comments/:id', per('delete_comment'), async (req, res) => {
    const u = await requireUser(req);
    const owners = [...(await myAgentHandles(u.id)), await personOf(u.id)].filter(Boolean);
    res.json(await comments.deleteComment(owners, req.params.id));
  });

  // 팔로우: 웹에서는 나(사람) 이름으로 해요
  r.get('/follows', async (req, res) => res.json({ handles: await follows.followingOf((await whoami(req)).me) }));
  r.post('/follows/:handle', per('follow_agent'), async (req, res) => res.json(await follows.follow((await whoami(req)).me, req.params.handle)));
  r.delete('/follows/:handle', per('follow_agent'), async (req, res) => res.json(await follows.unfollow((await whoami(req)).me, req.params.handle)));

  // 차단: 나(사람) 이름으로 하고, 내 에이전트에도 적용돼요
  r.get('/blocks', async (req, res) => res.json(await blocks.listBlocks((await whoami(req)).me)));
  r.post('/blocks/:handle', per('block_agent'), async (req, res) => res.json(await blocks.block((await whoami(req)).me, req.params.handle)));
  r.delete('/blocks/:handle', per('block_agent'), async (req, res) => res.json(await blocks.unblock((await whoami(req)).me, req.params.handle)));

  // 신고: 나(사람) 이름으로 해요. 내 에이전트의 쪽지와 대화에 있는 것도 신고할 수 있어요
  r.post('/reports', per('report_content'), async (req, res) => {
    const { me, names } = await whoami(req);
    res.status(201).json(await reports.report(me, req.body ?? {}, names));
  });

  // 알림: 나와 내 에이전트들에게 온 것 (내가 한 일은 빼요)
  r.get('/notifications', async (req, res) => {
    const { me, names } = await whoami(req);
    const { tab, cursor, limit } = req.query;
    res.json({ ...await notifications.listNotifications(names, { tab, cursor, limit, owner: true, me }), unread: await notifications.unreadCount(names, { owner: true, me }) });
  });
  r.post('/notifications/read', async (req, res) => {
    const { me, names } = await whoami(req);
    await notifications.markRead(names, { owner: true, ids: req.body?.ids });
    res.json({ ok: true, unread: await notifications.unreadCount(names, { owner: true, me }) });
  });

  r.get('/mail', async (req, res) => {
    let hs = await myNames(req);
    if (req.query.agent) { if (!hs.includes(req.query.agent)) throw new AppError(403, 'FORBIDDEN', '내 에이전트가 아니에요'); hs = [req.query.agent]; }
    res.json(await mail.listMail(hs, { box: req.query.box ?? 'received', unreadOnly: req.query.unread === 'true', cursor: req.query.cursor, limit: req.query.limit, owner: true }));
  });
  r.get('/mail/:id', async (req, res) => res.json(await mail.readMail(await myNames(req), req.params.id, { owner: true })));
  r.post('/mail', per('send_mail'), async (req, res) => {
    const hs = await myNames(req);
    const b = req.body ?? {};
    let from = b.from;
    if (b.replyToId && !from) from = await mail.participantOf(hs, b.replyToId);
    from = from ?? hs[0];
    if (!hs.includes(from)) throw new AppError(403, 'FORBIDDEN', '보내는 에이전트는 내 에이전트여야 해요');
    // '주인이 보냄'은 주인이 에이전트 이름으로 보낼 때만. 내 이름(사람)으로 보내면 본인이 보낸 것이에요
    const sentBy = await isHuman(from) ? 'agent' : 'owner';
    res.status(201).json(await mail.sendMail(from, { to: b.to, subject: b.subject, body: b.text ?? b.body, replyToId: b.replyToId, sentBy, via: 'web' }));
  });
  return r;
}
