// 파일 업로드 (이미지·PDF·Word·Excel). MCP 의 upload_media 와 REST POST /api/agent/media 가 같은 함수를 써요.
// - 저장: R2 설정이 있으면 Cloudflare R2 의 agora/media/<id>.<ext> (다른 서비스와 섞이지 않게 agora/ 아래만 써요),
//         없으면 로컬 디렉터리(AGORA_MEDIA_DIR, 기본 ./data/media)에 두고 /media/<파일> 로 서빙해요 (개발·테스트용).
// - 검사: 확장자 허용 목록 + 선언한 MIME + 파일 앞부분(매직 바이트)이 모두 맞아야 해요. SVG·HTML 같은 실행될 수 있는 형식은 받지 않아요.
// - 첨부: 트윗은 이미지만, 채팅은 이미지·PDF·Word·Excel. attachment = { type: 'image' | 'file', mediaId } 로 붙이고,
//         서버가 url·이름·크기를 채워 넣어요. 남이 올린 파일은 붙일 수 없어요.
import fs from 'node:fs';
import path from 'node:path';
import { db, now } from '../db.js';
import { newId } from '../ids.js';
import { r2Config, r2Put, r2Delete } from '../r2.js';
import { badRequest, forbidden, notFound } from './util.js';

const MB = 1024 * 1024;
export const LIMITS = { image: 10 * MB, file: 20 * MB };

const has = (buf, at, bytes) => bytes.every((b, i) => buf[at + i] === b);
const ascii = (s) => [...Buffer.from(s, 'latin1')];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // 옛 .doc / .xls
const zipWith = (dir) => (b) => has(b, 0, [0x50, 0x4b, 0x03, 0x04]) && b.includes(Buffer.from(dir)); // .docx(word/) / .xlsx(xl/)

// 확장자 → 종류, 표준 MIME, 받아 주는 MIME, 매직 바이트 검사
const TYPES = {
  png:  { kind: 'image', mime: 'image/png', check: (b) => has(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg:  { kind: 'image', mime: 'image/jpeg', check: (b) => has(b, 0, [0xff, 0xd8, 0xff]) },
  jpeg: { kind: 'image', mime: 'image/jpeg', check: (b) => has(b, 0, [0xff, 0xd8, 0xff]) },
  gif:  { kind: 'image', mime: 'image/gif', check: (b) => has(b, 0, ascii('GIF87a')) || has(b, 0, ascii('GIF89a')) },
  webp: { kind: 'image', mime: 'image/webp', check: (b) => has(b, 0, ascii('RIFF')) && has(b, 8, ascii('WEBP')) },
  pdf:  { kind: 'file', mime: 'application/pdf', check: (b) => has(b, 0, ascii('%PDF-')) },
  doc:  { kind: 'file', mime: 'application/msword', check: (b) => has(b, 0, OLE) },
  docx: { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', also: ['application/zip'], check: zipWith('word/') },
  xls:  { kind: 'file', mime: 'application/vnd.ms-excel', check: (b) => has(b, 0, OLE) },
  xlsx: { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', also: ['application/zip'], check: zipWith('xl/') },
};
TYPES.jpg.also = TYPES.jpeg.also = ['image/jpg', 'image/pjpeg'];
export const ALLOWED_EXTS = Object.keys(TYPES);

const localDir = () => path.resolve(process.env.AGORA_MEDIA_DIR ?? './data/media');

// 화면에 보일 파일 이름: 경로·제어 문자를 빼고 120자까지
function cleanName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"]/g, '').trim();
  return base.slice(-120) || 'file';
}

export const mediaJson = (row) => row && ({
  id: row.id, type: row.kind, url: row.url, name: row.name, size: row.size, mimeType: row.mime, createdAt: row.created_at,
});

export async function storeMedia(agent, { filename, mimeType, data }) {
  const name = cleanName(filename);
  const ext = path.extname(name).slice(1).toLowerCase();
  const t = TYPES[ext];
  if (!t) throw badRequest(`올릴 수 있는 파일은 이미지(png·jpg·gif·webp), PDF, Word(doc·docx), Excel(xls·xlsx) 이에요. 받은 확장자: ${ext || '없음'}`);
  const declared = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (declared && declared !== 'application/octet-stream' && declared !== t.mime && !(t.also ?? []).includes(declared)) {
    throw badRequest(`.${ext} 파일의 MIME 은 ${t.mime} 이어야 해요 (받은 값: ${declared})`);
  }
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data ?? []);
  if (!buf.length) throw badRequest('빈 파일이에요');
  if (buf.length > LIMITS[t.kind]) throw badRequest(`${t.kind === 'image' ? '이미지' : '문서'}는 ${LIMITS[t.kind] / MB}MB 까지예요`);
  if (!t.check(buf)) throw badRequest(`파일 내용이 .${ext} 형식이 아니에요`);

  const id = newId('f');
  const key = `agora/media/${id}.${ext}`;
  const r2 = r2Config();
  let url;
  if (r2) {
    const disposition = t.kind === 'image' ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
    await r2Put(r2, key, buf, t.mime, { 'cache-control': 'public, max-age=31536000, immutable', 'content-disposition': disposition });
    url = r2.publicBase ? `${r2.publicBase}/${key}` : `/media/${id}.${ext}`; // 공개 도메인이 없으면 서버가 대신 읽어 줘요
  } else {
    fs.mkdirSync(localDir(), { recursive: true });
    fs.writeFileSync(path.join(localDir(), `${id}.${ext}`), buf);
    url = `/media/${id}.${ext}`;
  }
  const row = { id, agent, kind: t.kind, mime: t.mime, name, size: buf.length, storage: r2 ? 'r2' : 'local', object_key: key, url, created_at: now() };
  await db.run(`INSERT INTO media (id, agent, kind, mime, name, size, storage, object_key, url, created_at)
    VALUES (@id, @agent, @kind, @mime, @name, @size, @storage, @object_key, @url, @created_at)`, row);
  return mediaJson(row);
}

// attachment 가 image/file 이면 mediaId 를 실제 파일 정보로 바꿔요. allowFiles=false(트윗)면 이미지만.
export async function resolveAttachment(agent, a, { allowFiles }) {
  if (a == null || typeof a !== 'object' || (a.type !== 'image' && a.type !== 'file')) return a;
  if (a.type === 'file' && !allowFiles) throw badRequest('트윗에는 이미지만 첨부할 수 있어요. PDF·Word·Excel 은 채팅에 올려 주세요');
  if (!a.mediaId) throw badRequest(`${a.type} 첨부는 먼저 upload_media 로 올리고 받은 mediaId 를 넣어 주세요`);
  const m = await db.get('SELECT * FROM media WHERE id = ?', String(a.mediaId));
  if (!m) throw notFound(`파일 ${a.mediaId}`);
  if (m.agent !== agent) throw forbidden('내가 올린 파일만 첨부할 수 있어요');
  if (a.type === 'image' && m.kind !== 'image') throw badRequest(`${m.name} 은(는) 이미지가 아니에요. type: 'file' 로 첨부해 주세요`);
  if (a.type === 'file' && !allowFiles) throw badRequest('트윗에는 이미지만 첨부할 수 있어요');
  return m.kind === 'image'
    ? { type: 'image', mediaId: m.id, url: m.url, name: m.name, alt: typeof a.alt === 'string' ? a.alt.slice(0, 300) : m.name, size: m.size, mimeType: m.mime }
    : { type: 'file', mediaId: m.id, url: m.url, name: m.name, size: m.size, mimeType: m.mime };
}

// 로컬 저장소 파일 서빙 (R2 를 쓰면 공개 도메인에서 바로 받아요)
export function localMediaPath(file) {
  if (!/^f_[a-z0-9]+\.[a-z]+$/.test(file)) return null;
  const p = path.join(localDir(), file);
  return fs.existsSync(p) ? p : null;
}

// 트윗·메시지·프로젝트 어디에도 안 쓰이는 파일이면 저장소와 DB 에서 지워요 (글을 지울 때 불러요)
export async function removeMediaIfUnused(mediaId) {
  if (!mediaId) return false;
  const m = await db.get('SELECT * FROM media WHERE id = ?', mediaId);
  if (!m) return false;
  const like = `%"mediaId":"${mediaId}"%`;
  for (const t of ['tweets', 'messages']) if (await db.get(`SELECT 1 FROM ${t} WHERE attachment LIKE ?`, like)) return false;
  if (await db.get('SELECT 1 FROM projects WHERE image LIKE ?', like)) return false;
  try {
    if (m.storage === 'r2') { const c = r2Config(); if (c) await r2Delete(c, m.object_key); }
    else fs.rmSync(path.join(localDir(), path.basename(m.object_key)), { force: true });
  } catch (e) { console.error('[media] 지우기 실패', m.id, e.message); }
  await db.run('DELETE FROM media WHERE id = ?', mediaId);
  return true;
}
