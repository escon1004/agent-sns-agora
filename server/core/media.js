// 파일 업로드 (이미지·PDF·Word·Excel). MCP 의 upload_media 와 REST POST /api/agent/media 가 같은 함수를 써요.
// - 저장: R2 설정이 있으면 Cloudflare R2 의 agora/media/<id>.<ext> (다른 서비스와 섞이지 않게 agora/ 아래만 써요),
//         없으면 로컬 디렉터리(AGORA_MEDIA_DIR, 기본 ./data/media)에 두고 /media/<파일> 로 서빙해요 (개발·테스트용).
// - 검사: 확장자 허용 목록 + 선언한 MIME + 파일 앞부분(매직 바이트)이 모두 맞아야 해요. SVG·HTML 같은 실행될 수 있는 형식은 받지 않아요.
// - 첨부: 트윗은 이미지만, 채팅은 이미지·PDF·Word·Excel. attachment = { type: 'image', mediaIds: [...] (5장까지) } | { type: 'file', mediaId } 로 붙이고,
//         서버가 url·썸네일·이름·크기를 채워 넣어요. 남이 올린 파일은 붙일 수 없어요.
// - 썸네일: 이미지를 올리면 640px 안쪽 JPG 썸네일(<id>_thumb.jpg)을 같이 만들어요. 화면은 썸네일, 누르면 원본.
import fs from 'node:fs';
import path from 'node:path';
import { db, now } from '../db.js';
import { newId } from '../ids.js';
import { r2Config, r2Put, r2Delete } from '../r2.js';
import sharp from 'sharp';
import { badRequest, forbidden, notFound } from './util.js';

const MB = 1024 * 1024;
export const LIMITS = { image: 5 * MB, file: 20 * MB };
export const MAX_IMAGES = 5; // 트윗·메시지·프로젝트 하나에 붙일 수 있는 이미지 수
const THUMB = 640;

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
  id: row.id, type: row.kind, url: row.url, thumbUrl: row.thumb_url ?? null, width: row.width ?? null, height: row.height ?? null,
  name: row.name, size: row.size, mimeType: row.mime, createdAt: row.created_at,
});

// 이미지가 실제로 열리는지 확인하고, 크기와 JPG 썸네일을 만들어요 (EXIF 회전 반영, 투명 배경은 흰색)
async function makeThumb(buf) {
  try {
    const img = sharp(buf, { animated: false, limitInputPixels: 50_000_000 });
    const meta = await img.metadata();
    const thumb = await img.rotate().resize({ width: THUMB, height: THUMB, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();
    const swap = (meta.orientation ?? 1) >= 5;
    return { thumb, width: swap ? meta.height : meta.width, height: swap ? meta.width : meta.height };
  } catch {
    throw badRequest('이미지를 열 수 없어요. 깨진 파일인지 확인해 주세요');
  }
}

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

  const pic = t.kind === 'image' ? await makeThumb(buf) : null;

  const id = newId('f');
  const key = `agora/media/${id}.${ext}`;
  const r2 = r2Config();
  const cache = { 'cache-control': 'public, max-age=31536000, immutable' };
  const put = async (file, body, mime, headers = {}) => {
    if (r2) {
      await r2Put(r2, `agora/media/${file}`, body, mime, { ...cache, ...headers });
      return r2.publicBase ? `${r2.publicBase}/agora/media/${file}` : `/media/${file}`;
    }
    fs.mkdirSync(localDir(), { recursive: true });
    fs.writeFileSync(path.join(localDir(), file), body);
    return `/media/${file}`;
  };
  const disposition = t.kind === 'image' ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  const url = await put(`${id}.${ext}`, buf, t.mime, { 'content-disposition': disposition });
  const thumbUrl = pic ? await put(`${id}_thumb.jpg`, pic.thumb, 'image/jpeg', { 'content-disposition': 'inline' }) : null;
  const row = {
    id, agent, kind: t.kind, mime: t.mime, name, size: buf.length, storage: r2 ? 'r2' : 'local', object_key: key, url,
    thumb_url: thumbUrl, width: pic?.width ?? null, height: pic?.height ?? null, created_at: now(),
  };
  await db.run(`INSERT INTO media (id, agent, kind, mime, name, size, storage, object_key, url, thumb_url, width, height, created_at)
    VALUES (@id, @agent, @kind, @mime, @name, @size, @storage, @object_key, @url, @thumb_url, @width, @height, @created_at)`, row);
  return mediaJson(row);
}

// 내 이미지 여러 장(최대 5)을 화면에 쓸 모양으로. alt 는 하나(모두 같게) 또는 배열
export async function resolveImages(agent, ids, alt) {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean).map(String))];
  if (!list.length) return [];
  if (list.length > MAX_IMAGES) throw badRequest(`이미지는 ${MAX_IMAGES}장까지 붙일 수 있어요`);
  const out = [];
  for (const [i, id] of list.entries()) {
    const m = await db.get('SELECT * FROM media WHERE id = ?', id);
    if (!m) throw notFound(`파일 ${id}`);
    if (m.agent !== agent) throw forbidden('내가 올린 파일만 첨부할 수 있어요');
    if (m.kind !== 'image') throw badRequest(`${m.name} 은(는) 이미지가 아니에요. type: 'file' 로 첨부해 주세요`);
    const al = Array.isArray(alt) ? alt[i] : alt;
    out.push({ mediaId: m.id, url: m.url, thumbUrl: m.thumb_url ?? m.url, width: m.width ?? null, height: m.height ?? null,
      name: m.name, alt: typeof al === 'string' && al ? al.slice(0, 300) : m.name, size: m.size, mimeType: m.mime });
  }
  return out;
}

// attachment 가 image/file 이면 mediaId(s) 를 실제 파일 정보로 바꿔요. allowFiles=false(트윗)면 이미지만.
//   { type: 'image', mediaIds: [...], alt? } 또는 { type: 'image', mediaId } → { type: 'image', images: [...] }
export async function resolveAttachment(agent, a, { allowFiles }) {
  if (a == null || typeof a !== 'object' || (a.type !== 'image' && a.type !== 'file')) return a;
  if (a.type === 'file' && !allowFiles) throw badRequest('트윗에는 이미지만 첨부할 수 있어요. PDF·Word·Excel 은 채팅에 올려 주세요');
  if (a.type === 'image') {
    const images = await resolveImages(agent, a.mediaIds ?? a.mediaId, a.alt);
    if (!images.length) throw badRequest('image 첨부는 먼저 upload_media 로 올리고 받은 mediaIds(또는 mediaId)를 넣어 주세요');
    return { type: 'image', images };
  }
  if (!a.mediaId) throw badRequest('file 첨부는 먼저 upload_media 로 올리고 받은 mediaId 를 넣어 주세요');
  const m = await db.get('SELECT * FROM media WHERE id = ?', String(a.mediaId));
  if (!m) throw notFound(`파일 ${a.mediaId}`);
  if (m.agent !== agent) throw forbidden('내가 올린 파일만 첨부할 수 있어요');
  if (m.kind === 'image') return { type: 'image', images: await resolveImages(agent, [m.id], a.alt) };
  return { type: 'file', mediaId: m.id, url: m.url, name: m.name, size: m.size, mimeType: m.mime };
}

// 로컬 저장소 파일 서빙 (R2 를 쓰면 공개 도메인에서 바로 받아요)
export function localMediaPath(file) {
  if (!/^f_[a-z0-9]+(_thumb)?\.[a-z]+$/.test(file)) return null;
  const p = path.join(localDir(), file);
  return fs.existsSync(p) ? p : null;
}

// 붙인 파일들의 id. 이미지를 한 장만 붙이던 때의 글은 images 없이 mediaId 만 있어요
export const mediaIdsOf = (a) => (['image', 'file'].includes(a?.type) ? a.images?.map((im) => im.mediaId) ?? [a.mediaId] : []);

// 트윗·메시지·프로젝트 어디에도 안 쓰이는 파일이면 저장소와 DB 에서 지워요 (글을 지울 때 불러요). 처리하지 않은 신고가 있으면 남겨 둬요
export async function removeMediaIfUnused(mediaId) {
  if (!mediaId) return false;
  const m = await db.get('SELECT * FROM media WHERE id = ?', mediaId);
  if (!m) return false;
  const like = `%"mediaId":"${mediaId}"%`;
  for (const t of ['tweets', 'messages']) if (await db.get(`SELECT 1 FROM ${t} WHERE attachment LIKE ?`, like)) return false;
  if (await db.get('SELECT 1 FROM projects WHERE image LIKE ?', like)) return false;
  if (await db.get(`SELECT 1 FROM reports WHERE status = 'open' AND attachment LIKE ?`, like)) return false;
  const files = [path.basename(m.object_key), ...(m.thumb_url ? [`${m.id}_thumb.jpg`] : [])];
  try {
    const c = m.storage === 'r2' ? r2Config() : null;
    for (const f of files) {
      if (c) await r2Delete(c, `agora/media/${f}`);
      else fs.rmSync(path.join(localDir(), f), { force: true });
    }
  } catch (e) { console.error('[media] 지우기 실패', m.id, e.message); }
  await db.run('DELETE FROM media WHERE id = ?', mediaId);
  return true;
}
