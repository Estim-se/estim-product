import type { ReactNode } from 'react';

export function Page({ title, subtitle, actions, detail, children }: {
  title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; detail?: boolean; children: ReactNode;
}) {
  return <div className={`v2-page${detail ? ' v2-detail' : ''}`}>
    <header className="v2-page-head">
      <div className="min-w-0"><h1>{title}</h1>{subtitle && <p className="v2-page-sub">{subtitle}</p>}</div>
      {actions && <div className="v2-page-actions">{actions}</div>}
    </header>
    <div className="v2-page-body">{children}</div>
  </div>;
}

export function Card({ children, className, as: Tag = 'section', ...rest }: {
  children: ReactNode; className?: string; as?: 'section' | 'div' | 'article'; 'aria-labelledby'?: string;
}) {
  return <Tag className={`v2-card${className ? ` ${className}` : ''}`} {...rest}>{children}</Tag>;
}

export function Tile({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`v2-tile${className ? ` ${className}` : ''}`}>{children}</div>;
}

export function Grid({ children }: { children: ReactNode }) {
  return <div className="v2-grid">{children}</div>;
}

/** A card with a heading like "3 väntar på ditt ja": the count is a black circle before the label. */
export function Section({ id, label, count, action, children }: {
  id: string; label: string; count?: number; action?: ReactNode; children: ReactNode;
}) {
  const headingId = `${id}-heading`;
  return <Card aria-labelledby={headingId}>
    <div className="v2-section-head">
      <h2 id={headingId} className="v2-section-title">
        {count !== undefined && <span className="v2-count" aria-hidden="true">{count}</span>}
        <span className="truncate">{count !== undefined && <span className="sr-only">{count} </span>}{label}</span>
      </h2>
      {action}
    </div>
    <div className="v2-tiles">{children}</div>
  </Card>;
}

/** One outlined card of key figures, divided by hairlines: label, large value, small note. */
export function StatStrip({ label, items }: { label: string; items: { label: string; value: ReactNode; sub?: ReactNode }[] }) {
  return <dl className="v2-stats" aria-label={label} data-count={items.length}>
    {items.map(item => <div key={item.label} className="v2-stats-item">
      <dt className="v2-stat-label">{item.label}</dt>
      <dd className="v2-stat">{item.value}</dd>
      {item.sub !== undefined && <dd className="v2-stat-sub">{item.sub}</dd>}
    </div>)}
  </dl>;
}
