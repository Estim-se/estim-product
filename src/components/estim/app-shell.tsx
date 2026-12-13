import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import demo from '@/data/demo.json';
import { Icon } from './icon';
import { Logo } from './logo';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { WorkspaceAccess } from './workspace-access';
import { SamtalNavLink } from './samtal-nav';
import { createUnreadTitleCycler, unreadTitleEnabled, UNREAD_TITLE_INTERVAL_MS } from '@/lib/unread-title';
import { needsAccountCheck } from '@/lib/no-company';
import { AccountStatusGate } from './no-company-page';
import { newUiMode, saveNewUiChoice, useNewUi } from '@/lib/new-ui';
import { AppShellV2 } from './v2/app-shell-v2';
import { useShowAfter } from './thread-history-hook';
import { anbudVisible } from '@/lib/anbud-flag';
import { isTestCompany } from '@/lib/feature-flag';
import { TestCompanyChip } from './test-company-chip';
import { takeConversationLink } from './conversation-link';

// Route-aware links preserve native navigation and the shared prototype state.
export function AppShell({ children, waiting, onReset }: {
  children: ReactNode; waiting: number; onReset: () => void;
}) {
  const { state } = useEstim();
  const path = useLocation().pathname;
  const workspace = useWorkspace();
  const navigate = useNavigate();
  // New look (flag VITE_NEW_UI, off by default): renders AppShellV2 instead; the shell below stays unchanged.
  const newUi = useNewUi();
  // App pages require a session: signed-out visitors are sent to the login page.
  useEffect(() => { if (!workspace.loading && !workspace.signedIn) void navigate({ to: '/auth', replace: true }); }, [workspace.loading, workspace.signedIn, navigate]);
  // A conversation link opened while signed out (notice mail) opens once the person has logged in.
  useEffect(() => {
    if (workspace.loading || !workspace.signedIn || path === '/inkorg') return;
    const id = takeConversationLink();
    if (id) void navigate({ to: '/inkorg', search: { konversation: id }, replace: true });
  }, [workspace.loading, workspace.signedIn, path, navigate]);
  // Unread count in the tab title (flag VITE_UNREAD_TITLE, real mode only): changed only while the tab is hidden,
  // and the page's own title is restored when it becomes visible.
  const titleOn = unreadTitleEnabled(import.meta.env['VITE_UNREAD_TITLE'], workspace.mode) && workspace.signedIn;
  // Counted only when the feature is on, so pages and tests without it never read the thread list.
  const unreadCount = titleOn ? state.threads.filter(thread => !thread.read).length : 0;
  const unreadRef = useRef(unreadCount);
  useEffect(() => { unreadRef.current = unreadCount; }, [unreadCount]);
  useEffect(() => {
    if (!titleOn) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    let cycler: ReturnType<typeof createUnreadTitleCycler> | null = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (cycler) document.title = cycler.reset();
      cycler = null;
    };
    const start = () => {
      if (cycler) return;
      const active = createUnreadTitleCycler(document.title);
      cycler = active;
      timer = setInterval(() => { document.title = active.tick(unreadRef.current); }, UNREAD_TITLE_INTERVAL_MS);
    };
    const onVisibilityChange = () => { if (document.hidden) start(); else stop(); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (document.hidden) start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stop();
    };
  }, [titleOn]);
  // The first read of the workspace: a slow one (network) says so; a quick one shows nothing, as before.
  if (workspace.loading) return <FirstLoad />;
  if (!workspace.signedIn) return null;
  const real = workspace.mode === 'real';
  // Preview and default both allow each browser to choose its look.
  const lookMode = newUiMode(import.meta.env['VITE_NEW_UI']);
  const lookPreview = lookMode === 'preview' || lookMode === 'default';
  const company = real ? workspace.data?.company?.name ?? 'Ditt företag' : demo.company.name;
  // Anbud links only when the server flag ANBUD_ENABLED is on; the mobile grid keeps one column per button.
  const anbud = anbudVisible(workspace);
  const mobileNav = ([
    ['/', 'Inkorg', 'inbox'], ['/offerter', 'Offerter', 'offert'], ['/anbud', 'Anbud', 'doc'], ['/kanaler', 'Kanaler', 'plug'], ['/installningar', 'Företaget', 'settings'],
  ] as const).filter(([to]) => anbud || to !== '/anbud');
  // Both modes share the bounded inbox layout and mobile navigation; data stays mode-specific.
  const shell = newUi ? <AppShellV2 waiting={waiting} onReset={onReset}>{children}</AppShellV2> : <div className={`app real-app${(path === '/' || path === '/inkorg') ? ' inbox-app' : ''}`}>
    <aside className="side" aria-label="Huvudnavigation">
      <div className="side-logo"><Logo /></div>
      <div className="ws"><div className="ws-badge">{real ? company.split(' ').map(n=>n[0]).slice(0,2).join('') : demo.company.initials}</div><div><b>{company}</b>{real && isTestCompany(workspace) && <TestCompanyChip />}<span>{real ? workspace.data?.profile?.display_name ?? '' : demo.company.users}</span></div></div>
      <div className="eyebrow">Kommunikation</div>
      <Button asChild variant="prototype" className="nav"><Link to="/" activeOptions={{ exact: true }} activeProps={{ className: 'active' }} className={path === '/inkorg' ? 'active' : undefined} title="Inkorg"><Icon name="inbox" /><span>Inkorg</span>{waiting > 0 && <span className="count">{waiting}</span>}</Link></Button>
      <Button asChild variant="prototype" className="nav"><Link to="/offerter" activeProps={{ className: 'active' }} title="Offerter"><Icon name="offert" /><span>Offerter</span></Link></Button>
      {anbud && <Button asChild variant="prototype" className="nav"><Link to="/anbud" activeProps={{ className: 'active' }} title="Anbud"><Icon name="doc" /><span>Anbud</span></Link></Button>}
      <SamtalNavLink />
      <div className="eyebrow">Ställ in</div>
      <Button asChild variant="prototype" className="nav"><Link to="/kanaler" activeProps={{ className: 'active' }} title="Kanaler"><Icon name="plug" /><span>Kanaler</span></Link></Button>
      <Button asChild variant="prototype" className="nav"><Link to="/installningar" activeProps={{ className: 'active' }} title="Företaget: uppgifter, priser, AI, dokument och team"><Icon name="settings" /><span>Företaget</span></Link></Button>
      <div className="side-bottom">
        {real&&workspace.data?.platform&&<Button asChild variant="prototype" className="nav"><Link to="/admin"><Icon name="trygg"/><span>Administration</span></Link></Button>}
        {real ? <Button variant="prototype" className="nav" onClick={() => workspace.setMode('demo')}>Visa demoföretag</Button> : <><Button variant="prototype" className="nav" onClick={() => workspace.setMode('real')}>Tillbaka till ditt företag</Button><Button variant="prototype" className="reset" onClick={onReset}>Återställ</Button></>}
        {lookPreview&&<Button variant="prototype" className="nav" onClick={()=>saveNewUiChoice(true)}><Icon name="spark"/><span>Prova nya utseendet</span></Button>}
        {workspace.signedIn?<Button variant="prototype" className="nav" title="Logga ut" onClick={()=>void workspace.signOut()}><Icon name="back"/><span>Logga ut</span></Button>:<Button asChild variant="prototype" className="nav"><Link to="/auth" title="Logga in"><Icon name="user"/><span>Logga in</span></Link></Button>}
      </div>
    </aside>
    <main className="main"><div className="panel"><div className="mobile-logo" aria-hidden="true"><Logo /></div><WorkspaceAccess>{children}</WorkspaceAccess></div></main>
    {<nav className={`mobile-main-nav ${anbud ? 'grid-cols-6!' : 'grid-cols-5!'}`} aria-label="Huvudnavigation i mobilen">{mobileNav.map(([to, label, icon]) => <Button key={to} asChild variant="prototype" className="nav"><Link to={to} activeOptions={{ exact: true }} activeProps={{ className: 'active' }} className={to === '/' && path === '/inkorg' ? 'active' : undefined}><Icon name={icon} /><span>{label}</span></Link></Button>)}<DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="prototype" className="nav" aria-label="Konto"><Icon name="user" /><span>Konto</span></Button></DropdownMenuTrigger><DropdownMenuContent align="end" side="top">{real ? <DropdownMenuItem onSelect={() => workspace.setMode('demo')}>Visa demoföretag</DropdownMenuItem> : <DropdownMenuItem onSelect={() => workspace.setMode('real')}>Tillbaka till ditt företag</DropdownMenuItem>}{real && workspace.data?.platform && <DropdownMenuItem asChild><Link to="/admin">Administration</Link></DropdownMenuItem>}{!real && <DropdownMenuItem onSelect={onReset}>Återställ</DropdownMenuItem>}{lookPreview && <DropdownMenuItem onSelect={() => saveNewUiChoice(true)}>Prova nya utseendet</DropdownMenuItem>}{workspace.signedIn ? <DropdownMenuItem onSelect={() => void workspace.signOut()}>Logga ut</DropdownMenuItem> : <DropdownMenuItem asChild><Link to="/auth">Logga in</Link></DropdownMenuItem>}</DropdownMenuContent></DropdownMenu></nav>}
  </div>;
  // Without a company, or with a failed read, the server says whether the person was removed or the company is
  // deactivated, and a page explains it instead of the app (flag VITE_NO_COMPANY_PAGE).
  return needsAccountCheck(import.meta.env['VITE_NO_COMPANY_PAGE'], workspace) ? <AccountStatusGate>{shell}</AccountStatusGate> : shell;
}

/** Shown while the workspace is read the first time, once that has taken longer than 0.6 s. */
function FirstLoad() {
  const slow = useShowAfter(true);
  return <div className="first-load" role="status" aria-live="polite">{slow ? 'Laddar…' : ''}</div>;
}
