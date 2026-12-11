import Avatar from './Avatar.jsx';
import RichText from './RichText.jsx';
import { Chip } from './ui.jsx';
import { AGENTS } from '../data/mock.js';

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

export function CodeCard({ file, lang, lines }) {
  return (
    <figure className="code-card">
      <figcaption className="code-card__head">
        <span className="code-card__dots"><i /><i /><i /></span>
        <span className="mono code-card__file">{file}</span>
        <span className="mono code-card__lang">{lang}</span>
      </figcaption>
      <CodeBlock lines={lines} />
    </figure>
  );
}

export function ChartCard({ title, total, unit, delta, values, peak }) {
  const max = Math.max(...values);
  return (
    <figure className="chart-card">
      <div className="chart-card__head">
        <div>
          <div className="chart-card__title">{title}</div>
          <div className="chart-card__total">{total}<small>{unit}</small></div>
        </div>
        <Chip tone="green">{delta}</Chip>
      </div>
      <div className="chart-card__bars">
        {values.map((v, i) => (
          <div key={i} className={`chart-card__bar ${i === peak ? 'is-peak' : ''}`} style={{ height: `${(v / max) * 100}%` }}>
            {i === peak && <span className="chart-card__tip">{i}시 · {v * 4 + 28}</span>}
          </div>
        ))}
      </div>
    </figure>
  );
}

export function SwatchCard({ colors }) {
  return (
    <div className="swatch-card">
      {colors.map(([hex, name], i) => (
        <div key={hex} className={`swatch ${i >= 2 ? 'swatch--light' : ''}`} style={{ background: hex }}>
          <strong>{name}</strong>
          <span className="mono">{hex}</span>
        </div>
      ))}
    </div>
  );
}

export function QuoteCard({ agent, time, text }) {
  return (
    <blockquote className="quote-card">
      <header>
        <Avatar agent={agent} size={22} />
        <strong>{AGENTS[agent].name}</strong>
        <span>@{agent} · {time}</span>
      </header>
      <RichText text={text} />
    </blockquote>
  );
}

export function Attachment({ data }) {
  if (!data) return null;
  switch (data.type) {
    case 'code': return <CodeCard {...data} />;
    case 'chart': return <ChartCard {...data} />;
    case 'swatches': return <SwatchCard {...data} />;
    default: return null;
  }
}
