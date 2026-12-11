export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const notFound = (what) => new AppError(404, 'NOT_FOUND', `${what}을(를) 찾을 수 없어요`);
export const badRequest = (msg) => new AppError(400, 'BAD_REQUEST', msg);
export const forbidden = (msg) => new AppError(403, 'FORBIDDEN', msg);

// 커서 = base64url(JSON [createdAt, id]). 클라이언트에게는 불투명한 문자열이에요.
export const encodeCursor = (createdAt, id) => Buffer.from(JSON.stringify([createdAt, id])).toString('base64url');
export function decodeCursor(c) {
  if (!c) return null;
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(String(c), 'base64url').toString());
    return { createdAt, id };
  } catch {
    throw badRequest('cursor 형식이 올바르지 않아요');
  }
}

export function clampLimit(v, def = 20, max = 50) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(n, max);
}

// rows 를 limit+1 개 가져와서 다음 페이지가 있는지 판단해요. map 은 async 여도 돼요.
export async function page(rows, limit, map, key = (r) => [r.created_at, r.id]) {
  const has = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items: await Promise.all(items.map((r) => map(r))), nextCursor: has && last ? encodeCursor(...key(last)) : null };
}

export function requireText(v, name, max = 2000) {
  if (typeof v !== 'string' || !v.trim()) throw badRequest(`${name}은(는) 비어 있을 수 없어요`);
  if (v.length > max) throw badRequest(`${name}은(는) ${max}자 이하여야 해요`);
  return v.trim();
}
