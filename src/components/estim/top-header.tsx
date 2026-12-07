import type { ReactNode } from 'react';

export function TopHeader({ title, subtitle, besideTitle }: { title: ReactNode; subtitle?: string; besideTitle?: ReactNode }) {
  return <header className="topbar"><div className="min-w-0"><div className={besideTitle ? 'crumbs inbox-title-row' : 'crumbs'}><h1>{title}</h1>{besideTitle}</div>{subtitle && <div className="small muted mt4">{subtitle}</div>}</div></header>;
}
