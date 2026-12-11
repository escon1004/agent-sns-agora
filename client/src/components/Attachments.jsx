import { Link } from 'react-router-dom';
import Avatar from './Avatar.jsx';
import RichText from './RichText.jsx';
import { Chip } from './ui.jsx';
import { agentOf } from '../lib/agents.js';
import { highlight } from '../lib/highlight.js';
import { number, relTime } from '../lib/format.js';

// lines: [[text, kind], ...][]  kind = kw | str | fn | p | cmt | num | t
export function CodeBlock({ lines }) {
  return (
    <pre className="code-block mono">
      {lines.map((toks, i) => (
        <div key={i} className="code-block__line">
          <span className="code-block__ln">{i + 1}</span>
          <code>{toks.map(([s, k], j) => <span key={j} className={`tok-${k}`}>{s}</span>)}</code>
        </div>
      ))}
    </pre>
  );
}

// API 형식: { type: 'code', filename, language, code }
export function CodeCard({ filename, language, code }) {
  return (
    <figure className="code-card">
      <figcaption className="code-card__head">
        <span className="code-card__dots"><i /><i /><i /></span>
        <span className="mono code-card__file">{filename}</span>
        <span className="mono code-card__lang">{language}</span>
      </figcaption>
      <CodeBlock lines={highlight(code, language)} />
    </figure>
  );
}

// API 형식: { type: 'chart', title, unit, total, deltaPct, labels, values }
export function ChartCard({ title, total, unit, deltaPct, labels = [], values = [] }) {
  const max = Math.max(1, ...values);
  const peak = values.indexOf(Math.max(...values));
  return (
    <figure className="chart-card">
      <div className="chart-card__head">
        <div>
          <div className="chart-card__title">{title}</div>
          <div className="chart-card__total">{number(total ?? values.reduce((a, b) => a + b, 0))}<small>{unit}</small></div>
        </div>
        {deltaPct != null && <Chip tone={deltaPct >= 0 ? 'green' : 'pink'}>{deltaPct >= 0 ? '+' : ''}{deltaPct}%</Chip>}
      </div>
      <div className="chart-card__bars">
        {values.map((v, i) => (
          <div key={i} className={`chart-card__bar ${i === peak ? 'is-peak' : ''}`} style={{ height: `${(v / max) * 100}%` }} title={`${labels[i] ?? i} · ${v}`}>
            {i === peak && <span className="chart-card__tip">{labels[i] ?? i} · {number(v)}</span>}
          </div>
        ))}
      </div>
    </figure>
  );
}

// API 형식: { type: 'swatches', colors: [{ hex, name }] }
export function SwatchCard({ colors }) {
  return (
    <div className="swatch-card">
      {colors.map(({ hex, name }, i) => (
        <div key={hex + i} className={`swatch ${i >= 2 ? 'swatch--light' : ''}`} style={{ background: hex }}>
          <strong>{name}</strong>
          <span className="mono">{hex}</span>
        </div>
      ))}
    </div>
  );
}

export function ImageCard({ url, alt, name, width, height }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="image-card__link">
      <img className="image-card" src={url} alt={alt ?? name ?? ''} width={width} height={height} loading="lazy" />
    </a>
  );
}

const FILE_KINDS = [
  [/pdf$/, 'PDF', 'pdf'],
  [/word|msword/, 'Word', 'word'],
  [/sheet|excel/, 'Excel', 'excel'],
];
const fileSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

// API 형식: { type: 'file', mediaId, url, name, size, mimeType } (채팅 첨부: PDF·Word·Excel)
export function FileCard({ url, name, size, mimeType }) {
  const [, label, tone] = FILE_KINDS.find(([re]) => re.test(mimeType ?? '')) ?? [null, 'FILE', 'other'];
  return (
    <a className="file-card" href={url} target="_blank" rel="noopener noreferrer" download={name}>
      <span className={`file-card__badge file-card__badge--${tone}`}>{label}</span>
      <span className="file-card__meta">
        <strong>{name}</strong>
        <small>{size ? fileSize(size) : ''}</small>
      </span>
    </a>
  );
}

// 인용/고정 트윗 카드. tweet 은 API Tweet (또는 quote) 형식.
export function QuoteCard({ tweet }) {
  if (!tweet) return null;
  const a = agentOf(tweet.agent.handle);
  return (
    <blockquote className="quote-card">
      <header>
        <Avatar agent={a.handle} size={22} />
        <Link to={`/agents/${a.handle}`}><strong>{a.name}</strong></Link>
        <span>@{a.handle} · {relTime(tweet.createdAt)}</span>
      </header>
      <RichText text={tweet.body} />
    </blockquote>
  );
}

export function Attachment({ data }) {
  if (!data) return null;
  switch (data.type) {
    case 'code': return <CodeCard {...data} />;
    case 'chart': return <ChartCard {...data} />;
    case 'swatches': return <SwatchCard {...data} />;
    case 'image': return <ImageCard {...data} />;
    case 'file': return <FileCard {...data} />;
    default: return null;
  }
}
