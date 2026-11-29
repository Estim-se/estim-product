import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { accountInitials, showNoCompanyPage } from '@/lib/no-company';

const fx = vi.hoisted(() => ({
  email: 'maja.berg@firma.se' as string | null,
  workspace: {
    mode: 'real' as 'demo' | 'real', signedIn: true, loading: false, error: '',
    data: { company: null as null | { name: string }, platform: false, profile: null },
    setMode: vi.fn(), signOut: vi.fn(), refresh: vi.fn(),
  },
  navigate: vi.fn(),
}));
vi.mock('@tanstack/react-router', () => ({
  useLocation: () => ({ pathname: '/' }),
  useNavigate: () => fx.navigate,
  Link: ({ to, activeOptions, activeProps, ...props }: { to: string; activeOptions?: unknown; activeProps?: unknown }) => <a href={to} {...props} />,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getUser: async () => ({ data: { user: fx.email ? { email: fx.email } : null } }) } } }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: [] }, actions: { openMobile: vi.fn() } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => fx.workspace }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));
vi.mock('@/components/estim/samtal-nav', () => ({ SamtalNavLink: () => null }));

import { AppShell } from '@/components/estim/app-shell';
import { NoCompanyPage } from '@/components/estim/no-company-page';

const base = () => ({ mode: 'real' as const, signedIn: true, loading: false, error: '', data: { company: null, platform: false } });

beforeEach(() => {
  vi.clearAllMocks();
  fx.email = 'maja.berg@firma.se';
  Object.assign(fx.workspace, { mode: 'real', signedIn: true, loading: false, error: '', data: { company: null, platform: false, profile: null } });
  fx.workspace.signOut.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('showNoCompanyPage', () => {
  it('shows only with the flag on, in real mode, for a signed-in non-admin whose read found no company', () => {
    expect(showNoCompanyPage('true', base())).toBe(true);
    expect(showNoCompanyPage(undefined, base())).toBe(false);
    expect(showNoCompanyPage('1', base())).toBe(false);
    expect(showNoCompanyPage('true', { ...base(), mode: 'demo' })).toBe(false);
    expect(showNoCompanyPage('true', { ...base(), signedIn: false })).toBe(false);
    expect(showNoCompanyPage('true', { ...base(), loading: true })).toBe(false);
    expect(showNoCompanyPage('true', { ...base(), error: 'Kunde inte läsa ditt konto.' })).toBe(false);
    expect(showNoCompanyPage('true', { ...base(), data: null })).toBe(false);
    expect(showNoCompanyPage('true', { ...base(), data: { company: { name: 'Bygg AB' }, platform: false } })).toBe(false);
    expect(showNoCompanyPage('true', { ...base(), data: { company: null, platform: true } })).toBe(false);
  });
});

describe('accountInitials', () => {
  it('takes two initials from the address and never fails', () => {
    expect(accountInitials('maja.berg@firma.se')).toBe('MB');
    expect(accountInitials('anna@firma.se')).toBe('AN');
    expect(accountInitials('å@firma.se')).toBe('Å');
    expect(accountInitials(null)).toBe('?');
    expect(accountInitials('@firma.se')).toBe('?');
  });
});

describe('AppShell', () => {
  it('keeps today\'s app while the flag is off', () => {
    render(<AppShell waiting={0} onReset={() => {}}>Innehåll</AppShell>);
    expect(screen.getByText('Inbjudan krävs')).toBeTruthy();
    expect(screen.queryByText('Du är inte med i något företag')).toBeNull();
  });

  it('shows the page instead of the app with the flag on, and the app for a member or a platform admin', () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    render(<AppShell waiting={0} onReset={() => {}}>Innehåll</AppShell>);
    expect(screen.getByRole('heading', { name: 'Du är inte med i något företag' })).toBeTruthy();
    expect(screen.queryByLabelText('Huvudnavigation')).toBeNull();
    cleanup();
    fx.workspace.data = { company: { name: 'Bygg AB' }, platform: false, profile: null };
    render(<AppShell waiting={0} onReset={() => {}}>Innehåll</AppShell>);
    expect(screen.getByText('Innehåll')).toBeTruthy();
    cleanup();
    fx.workspace.data = { company: null, platform: true, profile: null };
    render(<AppShell waiting={0} onReset={() => {}}>Innehåll</AppShell>);
    expect(screen.queryByText('Du är inte med i något företag')).toBeNull();
  });
});

describe('NoCompanyPage', () => {
  it('names the signed-in address and explains how to get back in', async () => {
    render(<NoCompanyPage />);
    expect(await screen.findByText('Inloggad som')).toBeTruthy();
    expect(screen.getAllByText('maja.berg@firma.se')).toHaveLength(2);
    expect(screen.getByText('MB')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Så kommer du tillbaka' }).querySelectorAll('li')).toHaveLength(2);
  });

  it('works without an address', async () => {
    fx.email = null;
    render(<NoCompanyPage />);
    await waitFor(() => expect(screen.getByText('När någon bjuder in dig till ett företag får du ett mejl.')).toBeTruthy());
    expect(screen.queryByText('Inloggad som')).toBeNull();
  });

  it('checks again and says so while there is still no company, or when the check fails', async () => {
    fx.workspace.refresh.mockResolvedValueOnce({ company: null });
    render(<NoCompanyPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Kontrollera igen' }));
    expect(await screen.findByText(/fortfarande inte med i något företag/)).toBeTruthy();
    fx.workspace.refresh.mockRejectedValueOnce(new Error('network'));
    fireEvent.click(screen.getByRole('button', { name: 'Kontrollera igen' }));
    expect(await screen.findByText('Kunde inte kontrollera kontot. Försök igen.')).toBeTruthy();
  });

  it('says nothing when the check finds a company, since the app replaces the page', async () => {
    fx.workspace.refresh.mockResolvedValueOnce({ company: { name: 'Bygg AB' } });
    render(<NoCompanyPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Kontrollera igen' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Kontrollera igen' })).toHaveProperty('disabled', false));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('opens the demo or signs out', async () => {
    render(<NoCompanyPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Visa demoläget' }));
    expect(fx.workspace.setMode).toHaveBeenCalledWith('demo');
    fireEvent.click(screen.getByRole('button', { name: 'Logga ut' }));
    await waitFor(() => expect(fx.workspace.signOut).toHaveBeenCalledTimes(1));
  });
});
