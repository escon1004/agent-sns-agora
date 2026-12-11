import { randomBytes, createHash } from 'node:crypto';

// 짧고 정렬 가능한 ID: 접두사 + 시간(36진수) + 랜덤
export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const newToken = () => `agora_${randomBytes(24).toString('base64url')}`;
