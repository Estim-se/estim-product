import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

// Anbud behind the server flag ANBUD_ENABLED (off by default): with the flag off no navigation link (v1 and v2,
// desktop and mobile) and no Anbud view on /anbud; with it on, everything is as before.
const fx = vi.hoisted(() => ({
  anbud: false, loading: false, newUi: false, navigate: vi.fn(), reset: vi.fn(),
}));
vi.mock('@/lib/new-ui', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/new-ui')>()), useNewUi: () => fx.newUi }));
vi.mock('@tanstack/react-router', () => ({
  useLocation: () => ({ pathname: '/' }),
  useNavigate: () => fx.navigate,
  Link: ({ to, activeOptions, activeProps, ...props }: { to: string; activeOptions?: unknown; activeProps?: unknown }) => <a href={to} {...props} />,
  createFileRoute: () => (options: { component: () => React.ReactNode }) => ({ options, useSearch: () => ({}) }),
}));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: [] }, actions: {} }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', signedIn: true, loading: fx.loading,
  data: fx.loading ? null : { company: { id: 'c1', name: 'Testbolag' }, platform: false, anbudEnabled: fx.anbud },
  setMode: vi.fn(), signOut: vi.fn(),
}) }));
vi.mock('@/components/estim/workspace-access', () => ({ WorkspaceAccess: ({ children }: React.PropsWithChildren) => <>{children}</> }));
vi.mock('@/components/estim/samtal-nav', () => ({ SamtalNavLink: () => null }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: React.PropsWithChildren) => <>{children}</>,
  DropdownMenuContent: ({ children }: React.PropsWithChildren) => <div role="menu">{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));
vi.mock('@/components/estim/prototype-page-shell', () => ({ PrototypePageShell: ({ children }: React.PropsWithChildren) => <>{children}</> }));
vi.mock('@/components/estim/tenders-page', () => ({ TendersPage: () => <p>Anbudsvy v1</p> }));
vi.mock('@/components/estim/v2/tenders-v2', () => ({ TendersPageV2: () => <p>Anbudsvy v2</p> }));

import { AppShell } from '@/components/estim/app-shell';
import { Route } from '@/routes/anbud';

afterEach(() => { cleanup(); vi.clearAllMocks(); Object.assign(fx, { anbud: false, loading: false, newUi: false }); });

const shell = () => render(<AppShell waiting={0} onReset={fx.reset}>Innehåll</AppShell>);
const anbudLinks = (root: Element | null) => root ? [...root.querySelectorAll('a[href="/anbud"]')] : [];

describe('navigation, old look', () => {
  it('has no Anbud link on desktop or mobile and five mobile columns when the flag is off', () => {
    const view = shell();
    const side = view.getByRole('complementary', { name: 'Huvudnavigation' });
    const mobile = view.getByRole('navigation', { name: 'Huvudnavigation i mobilen' });
    expect(anbudLinks(side)).toHaveLength(0);
    expect(anbudLinks(mobile)).toHaveLength(0);
    expect(mobile.className).toContain('grid-cols-5!');
    expect(mobile.className).not.toContain('grid-cols-6!');
    expect(view.queryByText('Anbud')).toBeNull();
  });
  it('keeps the Anbud link and six mobile columns when the flag is on', () => {
    fx.anbud = true;
    const view = shell();
    expect(anbudLinks(view.getByRole('complementary', { name: 'Huvudnavigation' }))).toHaveLength(1);
    const mobile = view.getByRole('navigation', { name: 'Huvudnavigation i mobilen' });
    expect(anbudLinks(mobile)).toHaveLength(1);
    expect(mobile.className).toContain('grid-cols-6!');
  });
});

describe('navigation, new look', () => {
  it('has no Anbud link in the sidebar or the bottom nav when the flag is off', () => {
    fx.newUi = true;
    const view = shell();
    const side = view.getByRole('complementary', { name: 'Huvudnavigation' });
    const bottom = view.getByRole('navigation', { name: 'Huvudnavigation i mobilen' });
    expect(anbudLinks(side)).toHaveLength(0);
    expect(anbudLinks(bottom)).toHaveLength(0);
    // Hem, Inkorg, Offerter and Mer fill the bottom nav.
    expect([...bottom.children].map(item => item.textContent)).toEqual(['Hem', 'Inkorg', 'Offerter', 'Mer']);
  });
  it('keeps the Anbud link in both menus when the flag is on', () => {
    fx.newUi = true;
    fx.anbud = true;
    const view = shell();
    expect(anbudLinks(view.getByRole('complementary', { name: 'Huvudnavigation' }))).toHaveLength(1);
    const bottom = view.getByRole('navigation', { name: 'Huvudnavigation i mobilen' });
    expect([...bottom.children].map(item => item.textContent)).toEqual(['Hem', 'Inkorg', 'Offerter', 'Anbud', 'Mer']);
  });
});

describe('/anbud route', () => {
  const page = () => { const Component = (Route as unknown as { options: { component: () => React.ReactNode } }).options.component; return render(<Component />); };
  it('mounts no Anbud view and sends the visitor to Hem when the flag is off', () => {
    const view = page();
    expect(view.queryByText(/Anbudsvy/)).toBeNull();
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/', search: {}, replace: true });
  });
  it('mounts nothing and waits while the workspace is loading', () => {
    fx.loading = true;
    const view = page();
    expect(view.queryByText(/Anbudsvy/)).toBeNull();
    expect(fx.navigate).not.toHaveBeenCalled();
  });
  it('mounts the Anbud view as before when the flag is on', () => {
    fx.anbud = true;
    expect(page().getByText('Anbudsvy v1')).toBeDefined();
    cleanup();
    fx.newUi = true;
    expect(page().getByText('Anbudsvy v2')).toBeDefined();
    expect(fx.navigate).not.toHaveBeenCalled();
  });
});
