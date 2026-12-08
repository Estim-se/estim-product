import { useCallback, useState, type ReactNode } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import demo from '@/data/demo.json';
import { newUiMode, saveNewUiChoice } from '@/lib/new-ui';
import { Icon } from '../icon';
import { useWorkspace } from '../workspace-provider';
import { WorkspaceAccess } from '../workspace-access';
import { SamtalNavLink } from '../samtal-nav';
import { Btn, initials } from './controls';
import { Sheet } from './sheet';
import { SearchDialog, useSearchShortcut } from './search';
import { anbudVisible } from '@/lib/anbud-flag';
import { calc, kr } from '@/lib/quote';
import { filterQuotes, tabCounts } from '@/lib/quotes-overview';
import { useEstim } from '../store-provider';

type NavItem = { to: '/' | '/inkorg' | '/offerter' | '/anbud'; label: string; icon: string; count?: number; plainCount?: number; exact?: boolean };

/** New app shell (flag VITE_NEW_UI): sidebar on desktop, bottom nav with a "Mer" sheet below 960px. */
export function AppShellV2({ children, waiting, onReset }: { children: ReactNode; waiting: number; onReset: () => void }) {
  const workspace = useWorkspace();
  // Tolerates a store without state (shell tests); the figures then stay hidden.
  const threads = useEstim().state?.threads ?? [];
  const quoteCounts = tabCounts(threads);
  const draftTotal = filterQuotes(threads, 'utkast').reduce((sum, t) => sum + calc(t.q).betala, 0);
  const sentCount = quoteCounts.alla - quoteCounts.utkast;
  const path = useLocation().pathname;
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  useSearchShortcut(useCallback(() => setSearchOpen(open => !open), []));
  const real = workspace.mode === 'real';
  const ownCompany = workspace.data?.company?.name ?? 'ditt företag';
  const company = real ? workspace.data?.company?.name ?? 'Ditt företag' : demo.company.name;
  const badge = real ? initials(company) : demo.company.initials;
  const platform = real && !!workspace.data?.platform;
  const person = (real ? workspace.data?.profile?.display_name?.trim() : '') || company;
  const role = real ? workspace.data?.role : undefined;
  const lookMode = newUiMode(import.meta.env['VITE_NEW_UI']);
  const preview = lookMode === 'preview' || lookMode === 'default';
  const nav: NavItem[] = [
    { to: '/', label: 'Hem', icon: 'home', exact: true },
    { to: '/inkorg', label: 'Inkorg', icon: 'inbox', count: waiting },
    { to: '/offerter', label: 'Offerter', icon: 'offert', plainCount: quoteCounts.utkast },
    // Server flag ANBUD_ENABLED (off by default) decides whether Anbud is in the menus.
    ...(anbudVisible(workspace) ? [{ to: '/anbud', label: 'Anbud', icon: 'doc' } as const] : []),
  ];
  const navLink = (item: NavItem, mobile: boolean) => {
    const active = item.exact ? path === item.to : path.startsWith(item.to);
    return <Link key={item.label} to={item.to} className={mobile ? 'v2-bnav-item' : 'v2-side-item'} data-active={active} aria-current={active ? 'page' : undefined}>
      <Icon name={item.icon} /><span>{item.label}</span>
      {!mobile && !!item.count && item.count > 0 && <span className="v2-count">{item.count}</span>}
      {!mobile && !!item.plainCount && item.plainCount > 0 && <span className="v2-side-num" aria-hidden="true">{item.plainCount}</span>}
    </Link>;
  };
  const close = () => setMoreOpen(false);
  // The same choices are used in the desktop account menu and the mobile "Mer" sheet.
  const accountItems = (mobile: boolean) => {
    const items: Array<{ key: string; label: string; icon?: string; to?: '/kanaler' | '/admin' | '/installningar' | '/samtal'; onSelect?: () => void }> = [];
    if (mobile) items.push(
      { key: 'kanaler', label: 'Kanaler', to: '/kanaler' },
      { key: 'settings', label: 'Inställningar', to: '/installningar' },
      { key: 'search', label: 'Sök', icon: 'search', onSelect: () => setSearchOpen(true) },
    );
    if (real) items.push({ key: 'demo', label: 'Visa demoföretag', onSelect: () => workspace.setMode('demo') });
    else items.push({ key: 'reset', label: 'Återställ', onSelect: onReset });
    if (platform) items.push({ key: 'admin', label: 'Administration', to: '/admin' });
    if (preview) items.push({ key: 'look', label: 'Använd gamla utseendet', onSelect: () => saveNewUiChoice(false) });
    items.push({ key: 'out', label: 'Logga ut', onSelect: () => void workspace.signOut() });
    return items;
  };
  return <div className="ui-v2 v2-shell">
    <aside className="v2-side" aria-label="Huvudnavigation">
      <div className="v2-side-brand">
        <span className="v2-side-mark" aria-hidden="true">{badge}</span>
        <span className="min-w-0"><b className="truncate">{company}</b><span className="v2-side-brand-sub">Företagskonto · estim</span></span>
      </div>
      <button type="button" className="v2-side-item v2-side-search" onClick={() => setSearchOpen(true)} aria-keyshortcuts="Meta+K Control+K">
        <Icon name="search" /><span>Sök</span><kbd aria-hidden="true">⌘K</kbd>
      </button>
      <nav className="v2-side-nav">{nav.map(item => navLink(item, false))}<SamtalNavLink /></nav>
      {quoteCounts.alla > 0 && <Link to="/offerter" className="v2-side-summary" aria-label={`${kr(draftTotal)} i offertutkast att granska, ${sentCount} av ${quoteCounts.alla} skickade`}>
        <b>{kr(draftTotal)}</b>
        <span>i offertutkast att granska</span>
        <span className="v2-side-meter" aria-hidden="true"><span style={{ width: `${Math.round(sentCount / quoteCounts.alla * 100)}%` }} /></span>
        <span className="v2-side-summary-foot">{sentCount} av {quoteCounts.alla} skickade</span>
      </Link>}
      <div className="v2-side-bottom">
        {([['/kanaler', 'Kanaler', 'plug'], ['/installningar', 'Inställningar', 'settings']] as const).map(([to, label, icon]) => {
          const active = path.startsWith(to);
          return <Link key={to} to={to} className="v2-side-item" data-active={active} aria-current={active ? 'page' : undefined}><Icon name={icon} /><span>{label}</span></Link>;
        })}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="v2-account" aria-label={`Konto: ${company}`}>
              <span className="v2-account-badge" aria-hidden="true">{initials(person).slice(0, 1)}</span>
              <span className="v2-account-who"><span className="v2-account-name">{person}</span>{role && <span className="v2-account-role">{role.charAt(0).toUpperCase() + role.slice(1)}</span>}</span>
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
        {accountItems(true).flatMap((item, i) => [...(i === 3 ? [<SamtalNavLink key="samtal" />] : []), item.to
          ? <Link key={item.key} to={item.to} className="v2-btn v2-btn-tonal" onClick={() => { item.onSelect?.(); close(); }}>{item.label}</Link>
          : <Btn key={item.key} variant={item.key === 'out' ? 'primary' : 'tonal'} {...(item.icon ? { icon: item.icon } : {})} onClick={() => { item.onSelect?.(); close(); }}>{item.label}</Btn>])}
      </div>
    </Sheet>
    <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
  </div>;
}
