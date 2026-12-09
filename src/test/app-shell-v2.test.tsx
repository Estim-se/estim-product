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
import { NEW_UI_STORAGE_KEY } from '@/lib/new-ui';
const shell = () => render(<AppShell waiting={3} onReset={fx.reset}>Innehåll</AppShell>);
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllEnvs(); window.localStorage.clear(); Object.assign(fx, { mode: 'real', signedIn: true, platform: false, newUi: true }); });

describe('AppShellV2', () => {
  it('keeps desktop demo navigation independent of the stored layout choice', () => {
    vi.stubEnv('VITE_NEW_UI', 'default');
    window.localStorage.setItem(NEW_UI_STORAGE_KEY, '1');
    const view = shell();
    fireEvent.click(view.getByRole('menuitem', { name: 'Visa demoföretag' }));
    expect(window.localStorage.getItem(NEW_UI_STORAGE_KEY)).toBe('1');
    expect(fx.setMode).toHaveBeenCalledWith('demo');
  });
  it('keeps mobile demo navigation independent of the stored layout choice', async () => {
    vi.stubEnv('VITE_NEW_UI', 'default');
    window.localStorage.setItem(NEW_UI_STORAGE_KEY, '1');
    const view = shell();
    fireEvent.click(view.getByRole('button', { name: 'Mer' }));
    const dialog = await view.findByRole('dialog');
    const button = [...dialog.querySelectorAll('button')].find(item => item.textContent === 'Visa demoföretag');
    expect(button).toBeDefined();
    if (!button) throw new Error('Missing demo action');
    fireEvent.click(button);
    expect(window.localStorage.getItem(NEW_UI_STORAGE_KEY)).toBe('1');
    expect(fx.setMode).toHaveBeenCalledWith('demo');
  });
  it('saves the v2 choice from the old default-mode shell', () => {
    vi.stubEnv('VITE_NEW_UI', 'default');
    fx.newUi = false;
    const view = shell();
    fireEvent.click(view.getByRole('button', { name: 'Prova nya utseendet' }));
    expect(window.localStorage.getItem(NEW_UI_STORAGE_KEY)).toBe('1');
    expect(fx.setMode).not.toHaveBeenCalled();
  });
  it('lists the account menu items and hides Administration from ordinary members', () => {
    const menu = shell().getByRole('menu');
    expect(menu.querySelector('a[href="/kanaler"]')).toBeNull();
    expect(menu.querySelector('a[href="/mobil"]')).toBeNull();
    expect(menu.querySelector('a[href="/admin"]')).toBeNull();
    expect(menu.textContent).toContain('Visa demoföretag');
    expect(menu.textContent).toContain('Logga ut');
  });
  it('shows Kanaler and Inställningar as sidebar links above the account button', () => {
    const side = shell().getByRole('complementary', { name: 'Huvudnavigation' });
    const links = [...side.querySelectorAll('.v2-side-bottom > a')].map(a => [a.getAttribute('href'), a.textContent]);
    expect(links).toEqual([['/kanaler', 'Kanaler'], ['/installningar', 'Inställningar']]);
    expect(side.querySelector('.v2-side-bottom [aria-label="Konto: Testbolag"]')).not.toBeNull();
  });
  it('lists Kanaler and Inställningar first in the mobile Mer sheet', async () => {
    const view = shell();
    fireEvent.click(view.getByRole('button', { name: 'Mer' }));
    const dialog = await view.findByRole('dialog');
    const items = [...dialog.querySelectorAll('.v2-more > a, .v2-more > button')].map(el => el.textContent);
    expect(items.slice(0, 2)).toEqual(['Kanaler', 'Inställningar']);
    expect(dialog.querySelector('a[href="/mobil"]')).toBeNull();
    expect(items).toContain('Logga ut');
    expect(items).not.toContain('Administration');
  });
  it('shows Administration in the Mer sheet only to platform admins', async () => {
    fx.platform = true;
    const view = shell();
    fireEvent.click(view.getByRole('button', { name: 'Mer' }));
    expect((await view.findByRole('dialog')).querySelector('a[href="/admin"]')).not.toBeNull();
  });
  it('shows Administration to platform admins', () => {
    fx.platform = true;
    expect(shell().getByRole('menu').querySelector('a[href="/admin"]')).not.toBeNull();
  });
  it.each([true, false])('opens the isolated demo through the menu in newUi=%s', newUi => {
    fx.newUi = newUi;
    const view = shell();
    fireEvent.click(view.getByRole('menuitem', { name: 'Visa demoföretag' }));
    expect(fx.setMode).toHaveBeenCalledWith('demo');
    expect(view.queryByLabelText('Välj läge')).toBeNull();
    expect(view.queryByText('Du tittar på demoföretaget.')).toBeNull();
  });
  it('keeps a way back to the company', () => {
    fx.mode = 'demo';
    const view = shell();
    fireEvent.click(view.getByRole('button', { name: 'Tillbaka till Testbolag' }));
    expect(fx.setMode).toHaveBeenCalledWith('real');
  });
  it('preserves resetting the isolated demo', () => {
    fx.mode = 'demo';
    const view = shell();
    fireEvent.click(view.getByRole('menuitem', { name: 'Återställ' }));
    expect(fx.reset).toHaveBeenCalledTimes(1);
    expect(fx.setMode).not.toHaveBeenCalled();
  });
  it.each(['real', 'demo'])('redirects to /auth when signed out in %s mode', mode => {
    fx.mode = mode; fx.signedIn = false;
    const view = shell();
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/auth', replace: true });
    expect(view.queryByRole('menu')).toBeNull();
  });
  it('places Sök third in the mobile Mer sheet with its icon, and opens search when clicked', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    try {
      const view = shell();
      fireEvent.click(view.getByRole('button', { name: 'Mer' }));
      const dialog = await view.findByRole('dialog');
      const items = [...dialog.querySelectorAll('.v2-more > a, .v2-more > button')].map(el => el.textContent);
      expect(items.slice(0, 3)).toEqual(['Kanaler', 'Inställningar', 'Sök']);
      const searchBtn = [...dialog.querySelectorAll('.v2-more > button')].find(el => el.textContent === 'Sök');
      expect(searchBtn?.querySelector('svg')).not.toBeNull();
      fireEvent.click(searchBtn!);
      expect(await view.findByPlaceholderText('Sök kund, konversation eller offert')).toBeDefined();
      expect(view.queryByRole('heading', { name: 'Mer' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
