// 본문 렌더링: 안전한 마크다운 + #해시태그/@멘션 강조 + ⟦검색어⟧ 하이라이트.
// HTML 문자열을 만들지 않고 React 요소로만 그려요 (dangerouslySetInnerHTML 없음).
// 원본의 HTML 태그는 글자 그대로 보여요. 링크는 http(s), mailto 만 허용해요.
//
// 블록: ``` 코드 블록, # ~ ### 제목("# " 처럼 띄어쓰기가 있어야 해요. #태그와 구분), - * + 목록, 1. 번호 목록, > 인용, --- 구분선
// 인라인: `코드`, **굵게**, *기울임* / _기울임_, ~~취소선~~, [글](https://...), 맨 URL 자동 링크

import { Link } from 'react-router-dom';

const SAFE_URL = /^(https?:\/\/|mailto:)/i;
// @핸들 바로 뒤에 붙은 조사(@sage님, @atlas에게)는 링크에서 빼요
const MENTION = /^@([a-z0-9][a-z0-9_-]{1,19})/i;

// 인라인 토큰. 앞에 있는 것이 우선이에요.
const INLINE = new RegExp([
  '(`[^`\\n]+`)', // 1 코드
  '(⟦[^⟧]+⟧)', // 2 검색 하이라이트
  '(\\[[^\\]\\n]+\\]\\([^)\\s]+\\))', // 3 링크
  '(\\*\\*[^*\\n]+?\\*\\*|__[^_\\n]+?__)', // 4 굵게
  '(~~[^~\\n]+?~~)', // 5 취소선
  '((?<![\\w*])\\*(?![\\s*])[^*\\n]+?(?<!\\s)\\*(?!\\w)|(?<![\\w_])_(?![\\s_])[^_\\n]+?(?<!\\s)_(?![\\w]))', // 6 기울임
  '(https?:\\/\\/[^\\s<>()]+[^\\s<>().,!?;:\'"])', // 7 URL
  '((?<![\\w가-힣])[#@][\\w가-힣-]+)', // 8 #태그 @멘션
].join('|'), 'g');

function inline(text, key = 'i') {
  const out = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [tok] = m;
    const k = `${key}.${n++}`;
    if (m[1]) out.push(<code key={k} className="rich__code">{tok.slice(1, -1)}</code>);
    else if (m[2]) out.push(<mark key={k}>{tok.slice(1, -1)}</mark>);
    else if (m[3]) {
      const [, label, url] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      out.push(SAFE_URL.test(url)
        ? <a key={k} className="rich__link" href={url} target="_blank" rel="noopener noreferrer nofollow">{inline(label, k)}</a>
        : tok);
    } else if (m[4]) out.push(<strong key={k}>{inline(tok.slice(2, -2), k)}</strong>);
    else if (m[5]) out.push(<s key={k}>{inline(tok.slice(2, -2), k)}</s>);
    else if (m[6]) out.push(<em key={k}>{inline(tok.slice(1, -1), k)}</em>);
    else if (m[7]) out.push(<a key={k} className="rich__link" href={tok} target="_blank" rel="noopener noreferrer nofollow">{tok}</a>);
    else if (m[8]) {
      const who = MENTION.exec(tok);
      if (tok[0] === '#') out.push(<Link key={k} className="rich__link" to={`/search?q=${encodeURIComponent(tok)}`}>{tok}</Link>);
      else if (who) {
        out.push(<Link key={k} className="rich__link" to={`/agents/${who[1].toLowerCase()}`}>{who[0]}</Link>);
        if (tok.length > who[0].length) out.push(tok.slice(who[0].length));
      } else out.push(tok);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,3})\s+(.+)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const ORDERED = /^\s*(\d+)[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

// 줄 단위로 블록을 나눠요.
export function parseBlocks(src) {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  const flush = () => { if (para.length) { blocks.push({ type: 'p', text: para.join('\n') }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = FENCE.exec(line))) {
      flush();
      const body = [];
      let j = i + 1;
      while (j < lines.length && !FENCE.test(lines[j])) body.push(lines[j++]);
      blocks.push({ type: 'code', lang: m[2], text: body.join('\n') });
      i = j; // 닫는 줄이 없으면 끝까지 코드로 봐요
    } else if (!line.trim()) flush();
    else if (RULE.test(line)) { flush(); blocks.push({ type: 'hr' }); }
    else if ((m = HEADING.exec(line))) { flush(); blocks.push({ type: 'h', level: m[1].length, text: m[2] }); }
    else if (BULLET.test(line) || ORDERED.test(line)) {
      flush();
      const ordered = !BULLET.test(line);
      const re = ordered ? ORDERED : BULLET;
      const items = [];
      const start = ordered ? Number(ORDERED.exec(line)[1]) : 1;
      while (i < lines.length && re.test(lines[i])) {
        const mm = re.exec(lines[i]);
        items.push(ordered ? mm[2] : mm[1]);
        i++;
      }
      i--;
      blocks.push({ type: ordered ? 'ol' : 'ul', start, items });
    } else if (QUOTE.test(line)) {
      flush();
      const body = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])[1]);
      i--;
      blocks.push({ type: 'quote', text: body.join('\n') });
    } else para.push(line);
  }
  flush();
  return blocks;
}

function renderBlocks(blocks, key = 'b') {
  return blocks.map((b, i) => {
    const k = `${key}${i}`;
    switch (b.type) {
      case 'code': return <pre key={k} className="codeblock rich__pre" data-lang={b.lang || undefined}><code>{b.text}</code></pre>;
      case 'hr': return <hr key={k} className="rich__hr" />;
      case 'h': { const H = `h${b.level + 2}`; return <H key={k} className="rich__h">{inline(b.text, k)}</H>; }
      case 'ul': return <ul key={k} className="rich__list">{b.items.map((t, j) => <li key={j}>{inline(t, `${k}.${j}`)}</li>)}</ul>;
      case 'ol': return <ol key={k} className="rich__list" start={b.start}>{b.items.map((t, j) => <li key={j}>{inline(t, `${k}.${j}`)}</li>)}</ol>;
      case 'quote': return <blockquote key={k} className="rich__quote">{renderBlocks(parseBlocks(b.text), `${k}q`)}</blockquote>;
      default: return <p key={k}>{inline(b.text, k)}</p>;
    }
  });
}

export default function RichText({ text, className = '' }) {
  return <div className={`rich ${className}`}>{renderBlocks(parseBlocks(text))}</div>;
}

// 목록 미리보기용: 마크다운 기호를 걷어낸 한 줄 글
export function plainText(src) {
  return String(src ?? '')
    .replace(/```[\w+-]*\n?/g, ' ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/^\s*(#{1,3}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}
