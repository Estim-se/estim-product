import { useState, type ReactNode } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import demo from '@/data/demo.json';
import { newUiMode, saveNewUiChoice } from '@/lib/new-ui';
import { Icon } from '../icon';
import { Logo } from '../logo';
import { useEstim } from '../store-provider';
import { useWorkspace } from '../workspace-provider';
import { WorkspaceAccess } from '../workspace-access';
import { SamtalNavLink } from '../samtal-nav';
import { Btn, initials } from './controls';
import { Sheet } from './sheet';

type NavItem = { to: '/' | '/inkorg' | '/offerter' | '/anbud'; label: string; icon: string; count?: number; exact?: boolean };

/** New app shell (flag VITE_NEW_UI): sidebar on desktop, bottom nav with a "Mer" sheet below 960px. */
export function AppShellV2({ children, waiting, onReset }: { children: ReactNode; waiting: number; onReset: () => void }) {
  const { actions } = useEstim();
  const workspace = useWorkspace();
  const path = useLocation().pathname;
  const [moreOpen, setMoreOpen] = useState(false);
  const real = workspace.mode === 'real';
  const ownCompany = workspace.data?.company?.name ?? 'ditt företag';
  const company = real ? workspace.data?.company?.name ?? 'Ditt företag' : demo.company.name;
  const badge = real ? initials(company) : demo.company.initials;
  const platform = real && !!workspace.data?.platform;
  const preview = newUiMode(import.meta.env['VITE_NEW_UI']) === 'preview';
  const nav: NavItem[] = [
    { to: '/', label: 'Hem', icon: 'home', exact: true },
    { to: '/inkorg', label: 'Inkorg', icon: 'inbox', count: waiting },
    { to: '/offerter', label: 'Offerter', icon: 'offert' },
    { to: '/anbud', label: 'Anbud', icon: 'doc' },
  ];
  const navLink = (item: NavItem, mobile: boolean) => {
    const active = item.exact ? path === item.to : path.startsWith(item.to);
    return <Link key={item.label} to={item.to} className={mobile ? 'v2-bnav-item' : 'v2-side-item'} data-active={active} aria-current={active ? 'page' : undefined}>
      <Icon name={item.icon} /><span>{item.label}</span>
      {!mobile && !!item.count && item.count > 0 && <span className="v2-count">{item.count}</span>}
    </Link>;
  };
  const close = () => setMoreOpen(false);
  // The same choices are used in the desktop account menu and the mobile "Mer" sheet.
  const accountItems = (mobile: boolean) => {
    const items: Array<{ key: string; label: string; to?: '/kanaler' | '/mobil' | '/admin' | '/installningar' | '/samtal'; onSelect?: () => void }> = [];
    if (mobile) items.push({ key: 'kanaler', label: 'Kanaler', to: '/kanaler' }, { key: 'settings', label: 'Inställningar', to: '/installningar' });
    items.push({ key: 'mobil', label: 'Appen i mobilen', to: '/mobil', onSelect: () => actions.openMobile(path) });
    if (real) items.push({ key: 'demo', label: 'Visa demoföretag', onSelect: () => workspace.setMode('demo') });
    else items.push({ key: 'reset', label: 'Återställ demo', onSelect: onReset });
    if (platform) items.push({ key: 'admin', label: 'Administration', to: '/admin' });
    if (preview) items.push({ key: 'look', label: 'Tillbaka till gamla utseendet', onSelect: () => saveNewUiChoice(false) });
    items.push({ key: 'out', label: 'Logga ut', onSelect: () => void workspace.signOut() });
    return items;
  };
  return <div className="ui-v2 v2-shell">
    <aside className="v2-side" aria-label="Huvudnavigation">
      <div className="v2-side-logo"><Logo /></div>
      <nav className="v2-side-nav">{nav.map(item => navLink(item, false))}<SamtalNavLink /></nav>
      <div className="v2-side-bottom">
        {([['/kanaler', 'Kanaler', 'plug'], ['/installningar', 'Inställningar', 'settings']] as const).map(([to, label, icon]) => {
          const active = path.startsWith(to);
          return <Link key={to} to={to} className="v2-side-item" data-active={active} aria-current={active ? 'page' : undefined}><Icon name={icon} /><span>{label}</span></Link>;
        })}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="v2-account" aria-label={`Konto: ${company}`}>
              <span className="v2-account-badge" aria-hidden="true">{badge}</span>
              <span className="v2-account-name">{company}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="ui-v2 v2-menu">
            {accountItems(false).map(item => item.key === 'out'
              ? [<DropdownMenuSeparator key="sep" />, <DropdownMenuItem key={item.key} onSelect={() => item.onSelect?.()}>{item.label}</DropdownMenuItem>]
              : item.to
                ? <DropdownMenuItem key={item.key} asChild><Link to={item.to} onClick={() => item.onSelect?.()}>{item.label}</Link></DropdownMenuItem>
                : <DropdownMenuItem key={item.key} onSelect={() => item.onSelect?.()}>{item.label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </aside>
    <main className="v2-main">
      {!real && <div className="v2-demo-banner" role="status">
        <span>Du tittar på demoföretaget.</span>
        <Btn variant="light" onClick={() => workspace.setMode('real')}>Tillbaka till {ownCompany}</Btn>
      </div>}
      <div className="v2-content"><WorkspaceAccess>{children}</WorkspaceAccess></div>
    </main>
    <nav className="v2-bnav" aria-label="Huvudnavigation i mobilen">
      {nav.map(item => navLink(item, true))}
      <button type="button" className="v2-bnav-item" onClick={() => setMoreOpen(true)}><Icon name="menu" /><span>Mer</span></button>
    </nav>
    <Sheet open={moreOpen} onOpenChange={setMoreOpen} title="Mer">
      <div className="v2-more">
        {accountItems(true).flatMap((item, i) => [...(i === 2 ? [<SamtalNavLink key="samtal" />] : []), item.to
          ? <Link key={item.key} to={item.to} className="v2-btn v2-btn-tonal" onClick={() => { item.onSelect?.(); close(); }}>{item.label}</Link>
          : <Btn key={item.key} variant={item.key === 'out' ? 'primary' : 'tonal'} onClick={() => { item.onSelect?.(); close(); }}>{item.label}</Btn>])}
      </div>
    </Sheet>
  </div>;
}
