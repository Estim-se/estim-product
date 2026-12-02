import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import demo from '@/data/demo.json';
import { Icon } from './icon';
import { Logo } from './logo';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { WorkspaceAccess } from './workspace-access';
import { SamtalNavLink } from './samtal-nav';
import { createUnreadTitleCycler, unreadTitleEnabled } from '@/lib/unread-title';
import { needsAccountCheck } from '@/lib/no-company';
import { AccountStatusGate } from './no-company-page';
import { newUiMode, saveNewUiChoice, useNewUi } from '@/lib/new-ui';
import { AppShellV2 } from './v2/app-shell-v2';

// Route-aware links preserve native navigation and the shared prototype state.
export function AppShell({ children, waiting, onReset }: {
  children: ReactNode; waiting: number; onReset: () => void;
}) {
  const { state, actions } = useEstim();
  const path = useLocation().pathname;
  const workspace = useWorkspace();
  const navigate = useNavigate();
  // New look (flag VITE_NEW_UI, off by default): renders AppShellV2 instead; the shell below stays unchanged.
  const newUi = useNewUi();
  // App pages require a session: signed-out visitors are sent to the login page.
  useEffect(() => { if (!workspace.loading && !workspace.signedIn) void navigate({ to: '/auth', replace: true }); }, [workspace.loading, workspace.signedIn, navigate]);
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
      timer = setInterval(() => { document.title = active.tick(unreadRef.current); }, 1000);
    };
    const onVisibilityChange = () => { if (document.hidden) start(); else stop(); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (document.hidden) start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stop();
    };
  }, [titleOn]);
  if (workspace.loading || !workspace.signedIn) return null;
  const real = workspace.mode === 'real';
  // In 'preview' each person can opt in to the new look from the account menu.
  const lookPreview = newUiMode(import.meta.env['VITE_NEW_UI']) === 'preview';
  const company = real ? workspace.data?.company?.name ?? 'Ditt företag' : demo.company.name;
  // Both modes share the bounded inbox layout and mobile navigation; data stays mode-specific.
  const shell = newUi ? <AppShellV2 waiting={waiting} onReset={onReset}>{children}</AppShellV2> : <div className={`app real-app${path === '/' ? ' inbox-app' : ''}`}>
    <aside className="side" aria-label="Huvudnavigation">
      <div className="side-logo"><Logo /></div>
      <div className="ws"><div className="ws-badge">{real ? company.split(' ').map(n=>n[0]).slice(0,2).join('') : demo.company.initials}</div><div><b>{company}</b><span>{real ? workspace.data?.profile?.display_name ?? '' : demo.company.users}</span></div></div>
      <div className="mode-switch" aria-label="Välj läge"><Button variant="prototype" className={real?'':'on'} aria-pressed={!real} title="Demoläge" onClick={()=>workspace.setMode('demo')}><Icon name="play"/><span>Demoläge</span></Button><Button variant="prototype" className={real?'on':''} aria-pressed={real} title="Verkligt läge" onClick={()=>workspace.setMode('real')}><Icon name="inbox"/><span>Verkligt läge</span></Button></div>
      <div className="eyebrow">Kommunikation</div>
      <Button asChild variant="prototype" className="nav"><Link to="/" activeOptions={{ exact: true }} activeProps={{ className: 'active' }} title="Inkorg"><Icon name="inbox" /><span>Inkorg</span>{waiting > 0 && <span className="count">{waiting}</span>}</Link></Button>
      <Button asChild variant="prototype" className="nav"><Link to="/offerter" activeProps={{ className: 'active' }} title="Offerter"><Icon name="offert" /><span>Offerter</span></Link></Button>
      <Button asChild variant="prototype" className="nav"><Link to="/anbud" activeProps={{ className: 'active' }} title="Anbud"><Icon name="doc" /><span>Anbud</span></Link></Button>
      <SamtalNavLink />
      <div className="eyebrow">Ställ in</div>
      <Button asChild variant="prototype" className="nav"><Link to="/kanaler" activeProps={{ className: 'active' }} title="Kanaler"><Icon name="plug" /><span>Kanaler</span></Link></Button>
      <Button asChild variant="prototype" className="nav"><Link to="/installningar" activeProps={{ className: 'active' }} title="Företaget: uppgifter, priser, AI, dokument och team"><Icon name="settings" /><span>Företaget</span></Link></Button>
      <div className="side-bottom">
        {real&&workspace.data?.platform&&<Button asChild variant="prototype" className="nav"><Link to="/admin"><Icon name="trygg"/><span>Administration</span></Link></Button>}
        <Button asChild variant="prototype" className="nav"><Link to="/mobil" activeProps={{ className: 'active' }} title="Appen i mobilen" onClick={() => actions.openMobile(path)}><Icon name="mobile" /><span>Appen i mobilen</span></Link></Button>
        {!real&&<Button variant="prototype" className="reset" onClick={onReset}>Återställ demo</Button>}
        {lookPreview&&<Button variant="prototype" className="nav" onClick={()=>saveNewUiChoice(true)}><Icon name="spark"/><span>Prova nya utseendet</span></Button>}
        {workspace.signedIn?<Button variant="prototype" className="nav" title="Logga ut" onClick={()=>void workspace.signOut()}><Icon name="back"/><span>Logga ut</span></Button>:<Button asChild variant="prototype" className="nav"><Link to="/auth" title="Logga in"><Icon name="user"/><span>Logga in</span></Link></Button>}
      </div>
    </aside>
    <main className="main"><div className="panel"><div className="mobile-logo" aria-hidden="true"><Logo /></div><WorkspaceAccess>{children}</WorkspaceAccess></div></main>
    {<nav className="mobile-main-nav grid-cols-6!" aria-label="Huvudnavigation i mobilen">{([
      ['/', 'Inkorg', 'inbox'], ['/offerter', 'Offerter', 'offert'], ['/anbud', 'Anbud', 'doc'], ['/kanaler', 'Kanaler', 'plug'], ['/installningar', 'Företaget', 'settings'],
    ] as const).map(([to, label, icon]) => <Button key={to} asChild variant="prototype" className="nav"><Link to={to} activeOptions={{ exact: true }} activeProps={{ className: 'active' }}><Icon name={icon} /><span>{label}</span></Link></Button>)}<DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="prototype" className="nav" aria-label="Konto och läge"><Icon name="user" /><span>Konto</span></Button></DropdownMenuTrigger><DropdownMenuContent align="end" side="top"><DropdownMenuItem onSelect={() => workspace.setMode('real')}>Live</DropdownMenuItem><DropdownMenuItem onSelect={() => workspace.setMode('demo')}>Demo</DropdownMenuItem><DropdownMenuSeparator />{real && workspace.data?.platform && <DropdownMenuItem asChild><Link to="/admin">Administration</Link></DropdownMenuItem>}<DropdownMenuItem asChild><Link to="/mobil" onClick={() => actions.openMobile(path)}>Appen i mobilen</Link></DropdownMenuItem>{!real && <DropdownMenuItem onSelect={onReset}>Återställ demo</DropdownMenuItem>}{lookPreview && <DropdownMenuItem onSelect={() => saveNewUiChoice(true)}>Prova nya utseendet</DropdownMenuItem>}{workspace.signedIn ? <DropdownMenuItem onSelect={() => void workspace.signOut()}>Logga ut</DropdownMenuItem> : <DropdownMenuItem asChild><Link to="/auth">Logga in</Link></DropdownMenuItem>}</DropdownMenuContent></DropdownMenu></nav>}
  </div>;
  // Without a company, or with a failed read, the server says whether the person was removed or the company is
  // deactivated, and a page explains it instead of the app (flag VITE_NO_COMPANY_PAGE).
  return needsAccountCheck(import.meta.env['VITE_NO_COMPANY_PAGE'], workspace) ? <AccountStatusGate>{shell}</AccountStatusGate> : shell;
}