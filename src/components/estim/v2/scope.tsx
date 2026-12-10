import type { ReactNode } from 'react';
import { useNewUi } from '@/lib/new-ui';

/**
 * Restyles an existing page with the new look (VITE_NEW_UI) without touching its logic.
 * Inside the app shell the .ui-v2 scope already exists; pages outside it (sign-in, admin) pass standalone.
 * With the flag off it renders the children unchanged, with no extra element.
 */
export function V2Scope({ standalone = false, children }: { standalone?: boolean; children: ReactNode }) {
  const on = useNewUi();
  if (!on) return <>{children}</>;
  return <div className={standalone ? 'ui-v2 v2-restyle v2-standalone' : 'v2-restyle'}>{children}</div>;
}

/** What a skeleton stands in for: list rows, a form (label + field, then a button) or a whole page (title, then rows). */
export type SkeletonShape = 'rows' | 'form' | 'page';

/** Loading state: a skeleton with the new look, the existing text otherwise. showLabel keeps the text visible above it. */
export function Loading({ label, rows = 3, className = 'muted', shape = 'rows', showLabel = false }: { label: string; rows?: number; className?: string; shape?: SkeletonShape; showLabel?: boolean }) {
  const on = useNewUi();
  if (!on) return <p className={className} role="status">{label}</p>;
  return <Skeleton label={label} rows={rows} shape={shape} showLabel={showLabel} />;
}

export function Skeleton({ label, rows = 3, shape = 'rows', showLabel = false }: { label: string; rows?: number; shape?: SkeletonShape; showLabel?: boolean }) {
  const items = Array.from({ length: rows }, (_, index) => index);
  return <div className={`v2-skeleton v2-skeleton-${shape}`} role="status" aria-live="polite">
    <span className={showLabel ? 'v2-skeleton-text' : 'sr-only'}>{label}</span>
    {shape === 'page' && <span className="v2-skeleton-bar v2-skeleton-title" aria-hidden="true" />}
    {shape === 'form'
      ? <>{items.map(index => <span key={index} className="v2-skeleton-field" aria-hidden="true"><span className="v2-skeleton-bar v2-skeleton-label" /><span className="v2-skeleton-bar v2-skeleton-input" /></span>)}<span className="v2-skeleton-bar v2-skeleton-button" aria-hidden="true" /></>
      : items.map(index => <span key={index} className="v2-skeleton-bar v2-skeleton-row" aria-hidden="true" />)}
  </div>;
}

/** Something is being worked on with nothing to stand in for (a connection, a check): a spinner beside the text. */
export function Working({ label }: { label: string }) {
  const on = useNewUi();
  if (!on) return <p role="status">{label}</p>;
  return <p className="v2-working" role="status" aria-live="polite"><span className="spin" aria-hidden="true" />{label}</p>;
}

/**
 * Page frame for states shown in place of a page (loading, error, no access): with the new look they get the same
 * margins as an ordinary page instead of sitting in the corner of the content panel. card centres a standalone step
 * or message in a card like the account pages. Unchanged with the flag off.
 */
export function StatePage({ card = false, children }: { card?: boolean; children: ReactNode }) {
  const on = useNewUi();
  if (!on) return <>{children}</>;
  if (card) return <div className="v2-restyle"><section className="page v2-state v2-state-centered"><div className="v2-state-card">{children}</div></section></div>;
  return <div className="v2-restyle"><section className="page v2-state">{children}</section></div>;
}
