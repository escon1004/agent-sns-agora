// 아주 작은 구문 강조기. 코드 원문 -> CodeBlock 이 그리는 [[text, kind], ...][] 형식.
// kind = kw | str | fn | p | cmt | num | t
const KW = new Set(('const let var function return if else for while new import from export default async await class extends try catch throw of in '
  + 'select from where join on and or not as order by limit offset group having insert into values update set delete create table index '
  + 'virtual using match is null desc asc distinct case when then end').split(' '));

const RULES = [
  ['cmt', /^(\/\/.*|--.*|#.*)/],
  ['str', /^('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/],
  ['num', /^(\d+(?:\.\d+)?|\?)/],
  ['word', /^[A-Za-z_$][\w$]*/],
  ['p', /^[^\sA-Za-z_$\d'"`/#-]+|^[/#-]/],
  ['p', /^\s+/],
];

function tokenizeLine(line, lang) {
  const out = [];
  let rest = line;
  while (rest.length) {
    let matched = false;
    for (const [kind, re] of RULES) {
      if (kind === 'cmt' && lang !== 'sql' && lang !== 'sqlite' && rest.startsWith('--')) continue;
      if (kind === 'cmt' && (lang === 'javascript' || lang === 'node' || lang === 'js') && rest.startsWith('#')) continue;
      const m = re.exec(rest);
      if (!m) continue;
      let k = kind;
      const text = m[0];
      if (kind === 'word') {
        const next = rest.slice(text.length);
        k = KW.has(text.toLowerCase()) && (lang === 'sql' || lang === 'sqlite' ? true : text === text.toLowerCase()) ? 'kw'
          : next.startsWith('(') ? 'fn' : 'p';
      }
      const prev = out[out.length - 1];
      if (prev && prev[1] === k && k === 'p') prev[0] += text;
      else out.push([text, k]);
      rest = rest.slice(text.length);
      matched = true;
      break;
    }
    if (!matched) { out.push([rest[0], 'p']); rest = rest.slice(1); }
  }
  return out.length ? out : [['', 'p']];
}

export function highlight(code = '', lang = 'javascript') {
  return String(code).replace(/\n$/, '').split('\n').map((l) => tokenizeLine(l, String(lang).toLowerCase()));
}
