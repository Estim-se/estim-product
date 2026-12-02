import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

const fx = vi.hoisted(() => ({
  mode: 'real', signedIn: true, platform: false as boolean, newUi: true,
  setMode: vi.fn(), signOut: vi.fn(), openMobile: vi.fn(), reset: vi.fn(), navigate: vi.fn(),
}));
vi.mock('@/lib/new-ui', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/new-ui')>()), useNewUi: () => fx.newUi }));
vi.mock('@tanstack/react-router', () => ({
  useLocation: () => ({ pathname: '/' }),
  useNavigate: () => fx.navigate,
  Link: ({ to, activeOptions, activeProps, ...props }: { to: string; activeOptions?: unknown; activeProps?: unknown }) => <a href={to} {...props} />,
}));
// Tolerates a store without state, like the other shell tests.
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ actions: { openMobile: fx.openMobile } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: fx.mode, signedIn: fx.signedIn, loading: false,
  data: { company: { name: 'Testbolag' }, platform: fx.platform },
  setMode: fx.setMode, signOut: fx.signOut,
}) }));
vi.mock('@/components/estim/workspace-access', () => ({ WorkspaceAccess: ({ children }: React.PropsWithChildren) => <>{children}</> }));
vi.mock('@/components/estim/samtal-nav', () => ({ SamtalNavLink: () => null }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: React.PropsWithChildren) => <>{children}</>,
  DropdownMenuContent: ({ children }: React.PropsWithChildren) => <div role="menu">{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({ children, onSelect, asChild }: React.PropsWithChildren<{ onSelect?: () => void; asChild?: boolean }>) => asChild ? <>{children}</> : <button type="button" role="menuitem" onClick={onSelect}>{children}</button>,
}));

import { AppShell } from '@/components/estim/app-shell';
const shell = () => render(<AppShell waiting={3} onReset={fx.reset}>Innehåll</AppShell>);
afterEach(() => { cleanup(); vi.clearAllMocks(); Object.assign(fx, { mode: 'real', signedIn: true, platform: false, newUi: true }); });

describe('AppShellV2', () => {
  it('lists the account menu items and hides Administration from ordinary members', () => {
    const menu = shell().getByRole('menu');
    expect(menu.querySelector('a[href="/kanaler"]')?.textContent).toBe('Kanaler');
    expect(menu.querySelector('a[href="/mobil"]')?.textContent).toBe('Appen i mobilen');
    expect(menu.querySelector('a[href="/admin"]')).toBeNull();
    expect(menu.textContent).toContain('Visa demoföretag');
    expect(menu.textContent).toContain('Logga ut');
  });
  it('shows Administration to platform admins', () => {
    fx.platform = true;
    expect(shell().getByRole('menu').querySelector('a[href="/admin"]')).not.toBeNull();
  });
  it('opens demo from the menu and has no Live/Demo switch', () => {
    const view = shell();
    fireEvent.click(view.getByRole('menuitem', { name: 'Visa demoföretag' }));
    expect(fx.setMode).toHaveBeenCalledWith('demo');
    expect(view.queryByLabelText('Välj läge')).toBeNull();
    expect(view.queryByText('Du tittar på demoföretaget.')).toBeNull();
  });
  it('shows the demo banner with a way back to the company', () => {
    fx.mode = 'demo';
    const view = shell();
    expect(view.getByText('Du tittar på demoföretaget.')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Tillbaka till Testbolag' }));
    expect(fx.setMode).toHaveBeenCalledWith('real');
  });
  it.each(['real', 'demo'])('redirects to /auth when signed out in %s mode', mode => {
    fx.mode = mode; fx.signedIn = false;
    const view = shell();
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/auth', replace: true });
    expect(view.queryByRole('menu')).toBeNull();
  });
});
