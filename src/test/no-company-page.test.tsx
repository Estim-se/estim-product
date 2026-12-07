import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { accountInitials, needsAccountCheck } from '@/lib/no-company';

const fx = vi.hoisted(() => ({
  email: 'maja.berg@firma.se' as string | null,
  workspace: {
    mode: 'real' as 'demo' | 'real', signedIn: true, loading: false, error: '',
    data: { company: null as null | { name: string }, platform: false, profile: null } as null | { company: null | { name: string }; platform: boolean; profile: null },
    setMode: vi.fn(), signOut: vi.fn(), refresh: vi.fn(),
  },
  navigate: vi.fn(),
  status: vi.fn(),
}));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (f: unknown) => f, createServerFn: () => { throw new Error('not in this test'); } }));
vi.mock('@/lib/account-status.functions', () => ({ accountStatus: (...a: unknown[]) => fx.status(...a) }));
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
const shell = () => render(<AppShell waiting={0} onReset={() => {}}>Innehåll</AppShell>);

beforeEach(() => {
  vi.clearAllMocks();
  // The committed .env may switch the flag on; every test states it.
  vi.stubEnv('VITE_NO_COMPANY_PAGE', '');
  fx.email = 'maja.berg@firma.se';
  Object.assign(fx.workspace, { mode: 'real', signedIn: true, loading: false, error: '', data: { company: null, platform: false, profile: null } });
  fx.workspace.signOut.mockResolvedValue(undefined);
  fx.status.mockResolvedValue({ state: 'none' });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('needsAccountCheck', () => {
  it('asks only with the flag on, in real mode, for a signed-in person without a company or with a failed read', () => {
    expect(needsAccountCheck('true', base())).toBe(true);
    expect(needsAccountCheck('true', { ...base(), error: 'Företaget är avaktiverat.', data: null })).toBe(true);
    expect(needsAccountCheck(undefined, base())).toBe(false);
    expect(needsAccountCheck('1', base())).toBe(false);
    expect(needsAccountCheck('true', { ...base(), mode: 'demo' })).toBe(false);
    expect(needsAccountCheck('true', { ...base(), signedIn: false })).toBe(false);
    expect(needsAccountCheck('true', { ...base(), loading: true })).toBe(false);
    expect(needsAccountCheck('true', { ...base(), data: null })).toBe(false);
    expect(needsAccountCheck('true', { ...base(), data: { company: { name: 'Bygg AB' }, platform: false } })).toBe(false);
    expect(needsAccountCheck('true', { ...base(), data: { company: null, platform: true } })).toBe(false);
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
  it('keeps today\'s app while the flag is off and asks nothing', () => {
    shell();
    expect(screen.getByText('Inbjudan krävs')).toBeTruthy();
    expect(fx.status).not.toHaveBeenCalled();
  });

  it('shows the removed page for a person without a company', async () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    shell();
    expect(await screen.findByRole('heading', { name: 'Du är inte med i något företag' })).toBeTruthy();
    expect(screen.queryByLabelText('Huvudnavigation')).toBeNull();
  });

  it('shows the deactivated page when the company is deactivated, which fails the read', async () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    fx.workspace.error = 'Kunde inte läsa företagets uppgifter.';
    fx.workspace.data = null;
    fx.status.mockResolvedValue({ state: 'inactive', companyName: 'Testarna Företag' });
    shell();
    expect(await screen.findByRole('heading', { name: 'Företagets konto är avstängt' })).toBeTruthy();
    expect(screen.getByText('Testarna Företag')).toBeTruthy();
  });

  it('keeps today\'s error and retry for a member whose read failed, or when the server cannot say', async () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    fx.workspace.error = 'Kunde inte läsa företagets uppgifter.';
    fx.status.mockResolvedValue({ state: 'member' });
    shell();
    expect(await screen.findByText('Kunde inte läsa företagets uppgifter.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Försök igen' })).toBeTruthy();
    cleanup();
    fx.status.mockRejectedValue(new Error('network'));
    shell();
    expect(await screen.findByText('Kunde inte läsa företagets uppgifter.')).toBeTruthy();
  });

  it('never asks for a member with a company or a platform admin', () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    fx.workspace.data = { company: { name: 'Bygg AB' }, platform: false, profile: null };
    shell();
    expect(screen.getByText('Innehåll')).toBeTruthy();
    cleanup();
    fx.workspace.data = { company: null, platform: true, profile: null };
    shell();
    expect(fx.status).not.toHaveBeenCalled();
  });
});

describe('NoCompanyPage', () => {
  it('names the address, explains the way back and offers estim\'s contact for a new company', async () => {
    render(<NoCompanyPage />);
    expect(await screen.findByText('Inloggad som')).toBeTruthy();
    expect(screen.getAllByText('maja.berg@firma.se')).toHaveLength(2);
    expect(screen.getByRole('list', { name: 'Så kommer du tillbaka' }).querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByText(/startat ett eget företag eller börjat på ett nytt/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /08-525 146 19/ }).getAttribute('href')).toBe('tel:+46852514619');
    expect(screen.getByRole('link', { name: /support@estim\.se/ }).getAttribute('href')).toBe('mailto:support@estim.se');
  });

  it('says when the account is deleted only when deletion is on, and the gate passes it on', async () => {
    render(<NoCompanyPage />);
    expect(screen.queryByText(/raderas automatiskt/)).toBeNull();
    cleanup();
    render(<NoCompanyPage variant={{ kind: 'removed', deletion: { date: '2027-03-15T10:00:00Z', days: 90 } }} />);
    expect(screen.getByText(/Kontot raderas automatiskt den 15 mars 2027/)).toBeTruthy();
    cleanup();
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    fx.status.mockResolvedValue({ state: 'none', deletion: { date: null, days: 120 } });
    shell();
    expect(await screen.findByText(/efter 120 dagar utan företag/)).toBeTruthy();
  });

  it('works without an address', async () => {
    fx.email = null;
    render(<NoCompanyPage />);
    await waitFor(() => expect(screen.getByText('När någon bjuder in dig till ett företag får du ett mejl.')).toBeTruthy());
    expect(screen.queryByText('Inloggad som')).toBeNull();
  });

  it('tells a deactivated company\'s member that the account is closed, without invitation steps', async () => {
    render(<NoCompanyPage variant={{ kind: 'inactive', companyName: 'Testarna Företag' }} />);
    expect(screen.getByRole('heading', { name: 'Företagets konto är avstängt' })).toBeTruthy();
    expect(screen.getByText(/har inte längre tillgång till estim/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Så kommer du tillbaka' })).toBeNull();
    expect(screen.getByRole('link', { name: /support@estim\.se/ })).toBeTruthy();
    expect(screen.queryByText(/pausat|tillfälligt/)).toBeNull();
  });

  it('opens the demo or signs out', async () => {
    render(<NoCompanyPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Visa demoföretag' }));
    expect(fx.workspace.setMode).toHaveBeenCalledWith('demo');
    fireEvent.click(screen.getByRole('button', { name: 'Logga ut' }));
    await waitFor(() => expect(fx.workspace.signOut).toHaveBeenCalledTimes(1));
  });
});

describe('the first read of the workspace', () => {
  it('shows nothing for a quick read, says "Laddar…" once it takes longer than 0.6 s, and shows the app when it ends', () => {
    vi.useFakeTimers();
    try {
      fx.workspace.data = { company: { name: 'Bygg AB' }, platform: false, profile: null };
      fx.workspace.loading = true;
      const view = shell();
      act(() => { vi.advanceTimersByTime(599); });
      expect(screen.getByRole('status').textContent).toBe('');
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByRole('status').textContent).toBe('Laddar…');
      expect(screen.queryByText('Innehåll')).toBeNull();
      fx.workspace.loading = false;
      view.rerender(<AppShell waiting={0} onReset={() => {}}>Innehåll</AppShell>);
      expect(screen.queryByText('Laddar…')).toBeNull();
      expect(screen.getByText('Innehåll')).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
});
