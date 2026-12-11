import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { InspectResult } from '@/lib/invite-rules';

const fx = vi.hoisted(() => ({
  inspect: vi.fn(), acceptNew: vi.fn(), acceptExisting: vi.fn(), acceptSigned: vi.fn(),
  email: null as string | null,
  setSession: vi.fn(), signOut: vi.fn(), navigate: vi.fn(), refresh: vi.fn(),
}));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (f: unknown) => f }));
vi.mock('@/lib/invite.functions', () => ({
  inspectInvitationV2: (...a: unknown[]) => fx.inspect(...a),
  acceptNewAccount: (...a: unknown[]) => fx.acceptNew(...a),
  acceptExistingAccount: (...a: unknown[]) => fx.acceptExisting(...a),
  acceptSignedIn: (...a: unknown[]) => fx.acceptSigned(...a),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: {
  getUser: async () => ({ data: { user: fx.email ? { email: fx.email } : null } }),
  setSession: (...a: unknown[]) => fx.setSession(...a),
  signOut: (...a: unknown[]) => fx.signOut(...a),
} } }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>, useNavigate: () => fx.navigate }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ realStore: { flush: async () => {} }, refresh: fx.refresh }) }));
vi.mock('@/components/estim/password-page', () => ({ PasswordPage: () => <p>Gamla inbjudningssidan</p> }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));

import { InvitationPage } from '@/components/estim/invitation-page';

const TOKEN = 'a'.repeat(64);
const session = { access_token: 'new-access', refresh_token: 'new-refresh' };
const pending = (over: Partial<Extract<InspectResult, { status: 'pending' }>> = {}): InspectResult => ({ status: 'pending', email: 'b@example.com', companyName: 'Bygg AB', inviterName: 'Anna', account: 'none', platform: false, ...over });

function open(url = `/inbjudan?token=${TOKEN}`) {
  window.history.replaceState(null, '', url);
  return render(<InvitationPage />);
}
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  fx.email = null;
  fx.setSession.mockResolvedValue({ error: null });
  fx.signOut.mockResolvedValue({ error: null });
  fx.refresh.mockResolvedValue(undefined);
  fx.navigate.mockResolvedValue(undefined);
});
afterEach(() => cleanup());

describe('InvitationPage', () => {
  it('uses the current page while the flag is off, also without a token', async () => {
    fx.inspect.mockResolvedValue({ status: 'disabled' });
    open();
    expect(await screen.findByText('Gamla inbjudningssidan')).toBeTruthy();
    cleanup();
    open('/inbjudan');
    expect(await screen.findByText('Gamla inbjudningssidan')).toBeTruthy();
  });

  it('says the invitation is no longer valid, naming the inviter, and for a missing token', async () => {
    fx.inspect.mockResolvedValue({ status: 'invalid', inviterName: 'Anna' });
    open();
    expect(await screen.findByText('Inbjudan gäller inte längre. Be Anna skicka en ny.')).toBeTruthy();
    cleanup();
    open('/inbjudan');
    expect(await screen.findByText('Inbjudan gäller inte längre. Be den som bjöd in dig skicka en ny.')).toBeTruthy();
  });

  it('shows the wrong account before any form and signs out only here', async () => {
    fx.inspect.mockResolvedValue(pending({ account: 'password' }));
    fx.email = 'a@example.com';
    open();
    expect(await screen.findByText(/Du är inloggad som/)).toBeTruthy();
    expect(screen.queryByLabelText('Lösenord')).toBeNull();
    // jsdom cannot reload; swap location only for the click and put the real one back afterwards.
    const real = window.location, reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...real, reload } });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Logga ut och fortsätt' }));
      await waitFor(() => expect(reload).toHaveBeenCalled());
      expect(fx.signOut).toHaveBeenCalledWith({ scope: 'local' });
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: real });
    }
  });

  it('creates a new account and lands in the inbox signed in', async () => {
    fx.inspect.mockResolvedValue(pending());
    fx.acceptNew.mockResolvedValue({ ok: true, session });
    open();
    await screen.findByText(/Skapa konto för/);
    type('Ditt namn (visas för kollegor)', 'Maja'); type(/Lösenord \(minst/, 'hemligt-lösen-1'); type('Bekräfta lösenord', 'hemligt-lösen-1');
    fireEvent.click(screen.getByRole('button', { name: 'Skapa konto och gå med' }));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/', replace: true }));
    expect(fx.acceptNew).toHaveBeenCalledWith({ data: { token: TOKEN, name: 'Maja', password: 'hemligt-lösen-1' } });
    expect(fx.setSession).toHaveBeenCalledWith(session);
  });

  it('fills in the name typed when inviting, and the person can correct it (INVITEE_NAMES)', async () => {
    fx.inspect.mockResolvedValue(pending({ inviteeName: 'Maja Svenson' }));
    fx.acceptNew.mockResolvedValue({ ok: true, session });
    open();
    await screen.findByText(/Skapa konto för/);
    await waitFor(() => expect((screen.getByLabelText('Ditt namn (visas för kollegor)') as HTMLInputElement).value).toBe('Maja Svenson'));
    type('Ditt namn (visas för kollegor)', 'Maja Svensson'); type(/Lösenord \(minst/, 'hemligt-lösen-1'); type('Bekräfta lösenord', 'hemligt-lösen-1');
    fireEvent.click(screen.getByRole('button', { name: 'Skapa konto och gå med' }));
    await waitFor(() => expect(fx.acceptNew).toHaveBeenCalledWith({ data: { token: TOKEN, name: 'Maja Svensson', password: 'hemligt-lösen-1' } }));
  });

  it('leaves the name empty when none was typed, and never creates an account with a blank name', async () => {
    fx.inspect.mockResolvedValue(pending({ inviteeName: null }));
    open();
    await screen.findByText(/Skapa konto för/);
    expect((screen.getByLabelText('Ditt namn (visas för kollegor)') as HTMLInputElement).value).toBe('');
    type('Ditt namn (visas för kollegor)', '   '); type(/Lösenord \(minst/, 'hemligt-lösen-1'); type('Bekräfta lösenord', 'hemligt-lösen-1');
    fireEvent.submit(screen.getByRole('button', { name: 'Skapa konto och gå med' }).closest('form')!);
    expect(await screen.findByText('Fyll i ditt namn.')).toBeTruthy();
    expect(fx.acceptNew).not.toHaveBeenCalled();
  });

  it('stops before the server when the passwords differ', async () => {
    fx.inspect.mockResolvedValue(pending());
    open();
    await screen.findByText(/Skapa konto för/);
    type('Ditt namn (visas för kollegor)', 'Maja'); type(/Lösenord \(minst/, 'hemligt-lösen-1'); type('Bekräfta lösenord', 'hemligt-lösen-2');
    fireEvent.click(screen.getByRole('button', { name: 'Skapa konto och gå med' }));
    expect(await screen.findByText('Lösenorden måste vara lika och ha minst 10 tecken.')).toBeTruthy();
    expect(fx.acceptNew).not.toHaveBeenCalled();
  });

  it('asks an existing account, signed in or not, for its current password', async () => {
    for (const email of [null, 'b@example.com']) {
      cleanup(); vi.clearAllMocks(); fx.setSession.mockResolvedValue({ error: null }); fx.navigate.mockResolvedValue(undefined);
      fx.email = email;
      fx.inspect.mockResolvedValue(pending({ account: 'password' }));
      fx.acceptExisting.mockResolvedValue({ ok: true, session });
      open();
      await screen.findByLabelText('E-post');
      expect(screen.queryByLabelText('Ditt namn (visas för kollegor)')).toBeNull();
      type('Lösenord', 'rätt-lösenord');
      fireEvent.click(screen.getByRole('button', { name: 'Gå med i Bygg AB' }));
      await waitFor(() => expect(fx.acceptExisting).toHaveBeenCalledWith({ data: { token: TOKEN, password: 'rätt-lösenord' } }));
      expect(fx.acceptSigned).not.toHaveBeenCalled();
    }
  });

  it('lets a signed-in account without a password choose one', async () => {
    fx.email = 'b@example.com';
    fx.inspect.mockResolvedValue(pending({ account: 'passwordless' }));
    fx.acceptSigned.mockResolvedValue({ ok: true, session });
    open();
    await screen.findByText(/Ange ditt namn och välj lösenord/);
    type('Ditt namn (visas för kollegor)', 'Maja'); type(/Lösenord \(minst/, 'nytt-lösenord'); type('Bekräfta lösenord', 'nytt-lösenord');
    fireEvent.click(screen.getByRole('button', { name: 'Gå med i Bygg AB' }));
    await waitFor(() => expect(fx.acceptSigned).toHaveBeenCalledWith({ data: { token: TOKEN, name: 'Maja', password: 'nytt-lösenord' } }));
  });

  it('sends a confirmed account without a password to "Glömt lösenord?" and offers no form', async () => {
    fx.inspect.mockResolvedValue(pending({ account: 'passwordless' }));
    open();
    expect(await screen.findByText(/saknar lösenord/)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows "already a member" and "another company" without any form', async () => {
    fx.inspect.mockResolvedValue({ status: 'member', companyName: 'Bygg AB', email: 'b@example.com' });
    open();
    expect(await screen.findByText(/Du är redan med i/)).toBeTruthy();
    cleanup();
    fx.inspect.mockResolvedValue({ status: 'other_company', email: 'b@example.com' });
    open();
    expect(await screen.findByText(/tillhör redan ett företag i estim/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('signs out here and points to sign-in when joining worked but no session could be set', async () => {
    fx.inspect.mockResolvedValue(pending({ account: 'password' }));
    fx.acceptExisting.mockResolvedValue({ ok: true, session: null, notice: 'Du är med i företaget. Logga in igen.' });
    open();
    await screen.findByLabelText('E-post');
    type('Lösenord', 'rätt-lösenord');
    fireEvent.click(screen.getByRole('button', { name: 'Gå med i Bygg AB' }));
    expect(await screen.findByText('Du är med i företaget. Logga in igen.')).toBeTruthy();
    expect(fx.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(fx.navigate).not.toHaveBeenCalled();
  });

  it('shows the server message when joining is refused', async () => {
    fx.inspect.mockResolvedValue(pending({ account: 'password' }));
    fx.acceptExisting.mockRejectedValue(new Error('Fel lösenord, eller för många försök. Försök igen om en stund.'));
    open();
    await screen.findByLabelText('E-post');
    type('Lösenord', 'fel-lösenord');
    fireEvent.click(screen.getByRole('button', { name: 'Gå med i Bygg AB' }));
    expect(await screen.findByText(/Fel lösenord/)).toBeTruthy();
  });

  it('drops an old Supabase #error from the address and still uses the token', async () => {
    fx.inspect.mockResolvedValue(pending());
    open(`/inbjudan?token=${TOKEN}#error=access_denied&error_code=otp_expired`);
    await screen.findByText(/Skapa konto för/);
    expect(window.location.hash).toBe('');
    expect(fx.inspect).toHaveBeenCalledWith({ data: { token: TOKEN } });
  });
});
