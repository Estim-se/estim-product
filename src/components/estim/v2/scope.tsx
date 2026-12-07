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

/** Loading state: skeleton rows with the new look, the existing text otherwise. */
export function Loading({ label, rows = 3, className = 'muted' }: { label: string; rows?: number; className?: string }) {
  const on = useNewUi();
  if (!on) return <p className={className} role="status">{label}</p>;
  return <Skeleton label={label} rows={rows} />;
}

export function Skeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return <div className="v2-skeleton" role="status" aria-live="polite">
    <span className="sr-only">{label}</span>
    {Array.from({ length: rows }, (_, index) => <span key={index} className="v2-skeleton-row" aria-hidden="true" />)}
  </div>;
}
