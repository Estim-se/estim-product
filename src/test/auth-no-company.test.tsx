import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Signing in by password or by link without an active company, with VITE_NO_COMPANY_PAGE on and off.
const fx = vi.hoisted(() => ({
  refresh: vi.fn(), signOut: vi.fn(), navigate: vi.fn(), login: vi.fn(), setSession: vi.fn(),
}));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (f: unknown) => f }));
vi.mock('@/lib/login.functions', () => ({ passwordLogin: (...a: unknown[]) => fx.login(...a) }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate, Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a> }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: {
  getUser: async () => ({ data: { user: { id: 'u1' } } }),
  setSession: (...a: unknown[]) => fx.setSession(...a),
} } }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ signedIn: false, data: null, refresh: fx.refresh, signOut: fx.signOut }) }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));

import { AuthCallback } from '@/components/estim/auth-callback';
import { AuthPage } from '@/components/estim/auth-page';

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('VITE_NO_COMPANY_PAGE', '');
  window.history.replaceState(null, '', '/auth/callback');
  fx.signOut.mockResolvedValue(undefined);
  fx.navigate.mockResolvedValue(undefined);
  fx.setSession.mockResolvedValue({ error: null });
  fx.login.mockResolvedValue({ ok: true, session: { access_token: 'a', refresh_token: 'r' } });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('AuthCallback', () => {
  it('signs out an account without a company while the flag is off', async () => {
    fx.refresh.mockResolvedValue({ company: null, platform: false });
    render(<AuthCallback />);
    expect(await screen.findByText('Kontot saknar åtkomst eller företaget är avaktiverat.')).toBeTruthy();
    expect(fx.signOut).toHaveBeenCalled();
    expect(fx.navigate).not.toHaveBeenCalled();
  });

  it('opens the app for an account without a company, or whose read fails, with the flag on', async () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    fx.refresh.mockResolvedValue({ company: null, platform: false });
    render(<AuthCallback />);
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/', replace: true }));
    cleanup(); fx.navigate.mockClear();
    fx.refresh.mockRejectedValue(new Error('Företaget är avaktiverat.'));
    render(<AuthCallback />);
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/', replace: true }));
    expect(fx.signOut).not.toHaveBeenCalled();
  });
});

describe('AuthPage', () => {
  function signIn() {
    render(<AuthPage />);
    fireEvent.change(screen.getByLabelText('E-post'), { target: { value: 'b@example.com' } });
    fireEvent.change(screen.getByLabelText('Lösenord'), { target: { value: 'hemligt-lösen-1' } });
    fireEvent.submit(screen.getByLabelText('E-post').closest('form')!);
  }

  it('signs out when the workspace cannot be read while the flag is off', async () => {
    fx.refresh.mockRejectedValue(new Error('Företaget är avaktiverat.'));
    signIn();
    expect(await screen.findByText('Fel e-post eller lösenord')).toBeTruthy();
    expect(fx.signOut).toHaveBeenCalled();
  });

  it('opens the app instead when the flag is on, so a deactivated company is explained', async () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true');
    fx.refresh.mockRejectedValue(new Error('Företaget är avaktiverat.'));
    signIn();
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/', replace: true }));
    expect(fx.signOut).not.toHaveBeenCalled();
  });
});
