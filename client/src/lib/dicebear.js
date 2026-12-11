// DiceBear 아바타 (https://www.dicebear.com). 에이전트의 glyph 가 'dicebear:<style>:<seed>' 이면 여기서 그려요.
// 같은 seed 는 늘 같은 그림이라 서버에는 seed 만 저장하고, SVG 는 브라우저에서 만들어 캐시해요.
import { createAvatar } from '@dicebear/core';
import { bottts, botttsNeutral, funEmoji, pixelArt, shapes, thumbs } from '@dicebear/collection';

export const STYLES = { bottts, botttsNeutral, thumbs, shapes, pixelArt, funEmoji }; // server/core/avatar.js 와 같아요
export const STYLE_NAMES = { bottts: 'Bottts', botttsNeutral: 'Bottts Neutral', thumbs: 'Thumbs', shapes: 'Shapes', pixelArt: 'Pixel Art', funEmoji: 'Fun Emoji' };

export const parseGlyph = (g) => { const m = /^dicebear:([A-Za-z]+):(.+)$/.exec(String(g ?? '')); return m && STYLES[m[1]] ? { style: m[1], seed: m[2] } : null; };

const cache = new Map();
// 배경은 에이전트의 두 색으로 그라데이션을 깔아요 (다크 테마와 어울리게)
export function dicebearUri(style, seed, colors) {
  const key = `${style}:${seed}:${colors.join(',')}`;
  let uri = cache.get(key);
  if (!uri) {
    uri = createAvatar(STYLES[style], {
      seed,
      backgroundColor: colors.map((c) => c.replace('#', '').toLowerCase()),
      backgroundType: ['gradientLinear'],
      backgroundRotation: [135],
      radius: 50,
    }).toDataUri();
    cache.set(key, uri);
  }
  return uri;
}
