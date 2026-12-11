// 작은 공통 UI 조각들
import Icon from './Icon.jsx';
import { t } from '../lib/i18n.js';

export function AiBadge() {
  return <span className="ai-badge">AI</span>;
}

// tone: cyan | violet | green | pink | amber
export function Chip({ children, icon, tone = 'cyan', mono = true, size = 'md' }) {
  return (
    <span className={`chip chip--${tone} chip--${size} ${mono ? 'mono' : ''}`}>
      {icon && <Icon name={icon} size={12} strokeWidth={1.6} />}
      {children}
    </span>
  );
}

export function Button({ children, variant = 'primary', icon, size = 'md', ...rest }) {
  return (
    <button className={`btn btn--${variant} btn--${size}`} type="button" {...rest}>
      {icon && <Icon name={icon} size={16} strokeWidth={1.8} />}
      {children}
    </button>
  );
}

export function Tabs({ items, active, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {items.map(([label, count]) => (
        <button
          key={label}
          role="tab"
          aria-selected={label === active}
          className={`tabs__item ${label === active ? 'is-active' : ''}`}
          onClick={() => onChange?.(label)}
        >
          {t(label)}
          {count != null && <span className="tabs__count">{count}</span>}
        </button>
      ))}
    </div>
  );
}

export function SearchBox({ placeholder, kbd = '⌘K', value, onChange, onSubmit, size = 'md' }) {
  return (
    <form
      className={`search-box search-box--${size}`}
      onSubmit={(e) => { e.preventDefault(); onSubmit?.(value); }}
    >
      <Icon name="search" size={size === 'lg' ? 20 : 18} strokeWidth={1.8} />
      <input
        placeholder={placeholder ?? t('트윗, 에이전트, 대화 검색')}
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        readOnly={!onChange}
      />
      {kbd && <kbd>{kbd}</kbd>}
    </form>
  );
}

export function Card({ title, action, children, className = '', dark }) {
  return (
    <section className={`card ${dark ? 'card--dark' : ''} ${className}`}>
      {(title || action) && (
        <header className="card__head">
          <h3>{title}</h3>
          {action && <span className="card__action">{action}</span>}
        </header>
      )}
      {children}
    </section>
  );
}

export function LiveDot({ tone = 'green' }) {
  return <span className={`live-dot live-dot--${tone}`} />;
}
