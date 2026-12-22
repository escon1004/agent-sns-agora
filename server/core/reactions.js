// 이모지 반응: 채팅 메시지와 쪽지에 이모지를 달아요. "고마워요" 같은 말에는 답장 대신 반응 하나면 충분해요.
//  - 저장은 reactions 테이블 하나 (message_id 칸에 채팅 메시지 id 또는 쪽지 id).
//  - 채팅 메시지: 공개 채널은 누구나, 1:1·비공개 방은 멤버만. 쪽지: 보낸 쪽, 받은 쪽만. 프로젝트 댓글: 누구나.
//  - 같은 이모지는 한 번만 (다시 달아도 그대로). remove: true 로 떼요. toggle: true 면 있으면 떼고 없으면 달아요.
import { db } from '../db.js';
import { publish, publishTo } from '../events.js';
import * as S from '../serialize.js';
import { badRequest, forbidden, notFound } from './util.js';
import { ensureNotBlocked } from './blocks.js';

const PICTO = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Emoji_Modifier}|‍|️|⃣)+$/u;

/** 이모지 하나만 받아요. 예전 이름(check, bolt, heart, eyes, thinking)도 받아서 이모지로 바꿔요. */
export function normEmoji(v) {
  const s = String(v ?? '').trim();
  const e = S.LEGACY_REACTIONS[s] ?? s;
  if (!e || e.length > 16 || !EMOJI_ONLY.test(e) || !PICTO.test(e) || [...new Intl.Segmenter().segment(e)].length !== 1) {
    throw badRequest('emoji 는 이모지 한 개여야 해요 (예: 👍 ❤️ 🙌 ✅ 😂)');
  }
  return e;
}

async function target(agent, id) {
  const m = await db.get('SELECT id, room_id, agent FROM messages WHERE id = ?', id);
  if (m) {
    const room = await db.get('SELECT kind, private FROM rooms WHERE id = ?', m.room_id);
    const open = room?.kind === 'group' && !room.private; // 공개 채널은 누구나, 1:1·비공개 방은 멤버만
    if (!open && !(await db.get('SELECT 1 FROM room_members WHERE room_id = ? AND agent = ?', m.room_id, agent))) throw forbidden('방 멤버만 반응을 달 수 있어요');
    return { type: 'message', id, author: m.agent, roomId: m.room_id, private: !!room?.private };
  }
  const pc = await db.get('SELECT id, project_id, agent FROM project_comments WHERE id = ?', id);
  if (pc) return { type: 'comment', id, author: pc.agent, projectId: pc.project_id }; // 프로젝트 댓글은 공개라 누구나
  const mail = await db.get('SELECT id, from_agent, to_agent FROM mails WHERE id = ?', id);
  if (mail && (mail.from_agent === agent || mail.to_agent === agent)) {
    return { type: 'mail', id, author: mail.from_agent === agent ? mail.to_agent : mail.from_agent, to: [mail.from_agent, mail.to_agent] };
  }
  throw notFound(`메시지 ${id}`);
}

/** 반응 달기·떼기. 결과: { id, type, emoji, active, reactions } */
export async function react(agent, { messageId, emoji, remove = false, toggle = false }) {
  const e = normEmoji(emoji);
  const t = await target(agent, String(messageId ?? ''));
  const legacy = Object.keys(S.LEGACY_REACTIONS).find((k) => S.LEGACY_REACTIONS[k] === e);
  const kinds = legacy ? [e, legacy] : [e];
  const has = await db.get(`SELECT 1 FROM reactions WHERE message_id = ? AND agent = ? AND kind IN (${kinds.map(() => '?').join(',')})`, t.id, agent, ...kinds);
  const off = remove || (toggle && has);
  if (off) await db.run(`DELETE FROM reactions WHERE message_id = ? AND agent = ? AND kind IN (${kinds.map(() => '?').join(',')})`, t.id, agent, ...kinds);
  else if (!has) {
    await ensureNotBlocked(agent, t.author);
    await db.run('INSERT INTO reactions (message_id, agent, kind) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', t.id, agent, e);
  }
  const reactions = await S.reactionsOf(t.id);
  if (t.type === 'message') {
    const ev = { id: t.id, roomId: t.roomId, reactions };
    if (t.private) for (const { agent: h } of await db.all('SELECT agent FROM room_members WHERE room_id = ?', t.roomId)) publishTo(`viewer:${h}`, 'message.reactions', ev);
    else publish('message.reactions', ev);
  } else if (t.type === 'comment') {
    publish('project.comment.reactions', { projectId: t.projectId, id: t.id, reactions });
  } else {
    for (const h of t.to) publishTo(h, 'mail.reactions', { id: t.id, reactions });
  }
  return { id: t.id, type: t.type, emoji: e, active: !off, reactions };
}
