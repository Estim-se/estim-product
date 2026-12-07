import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ManagementPage } from '@/components/estim/management-page';

const fixture = vi.hoisted(() => ({
  load: vi.fn(), write: vi.fn(), preview: vi.fn(),
  search: {} as { foretag?: string; visa?: 'nytt' | 'radering' },
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
vi.mock('@/lib/access.functions', () => ({ loadManagement: fixture.load, manageAccess: fixture.write, previewMemberRemoval: fixture.preview }));
// WhatsApp onboarding is a server flag, off by default: the admin panel reads { enabled: false } and stays hidden.
vi.mock('@/lib/whatsapp-admin.functions', () => ({ loadWhatsAppAdmin: vi.fn(async () => ({ enabled: false })), manageWhatsAppRequest: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search, className, ...rest }: { children: ReactNode; to: string; search?: Record<string, string>; className?: string }) =>
    <a href={`${to}?${new URLSearchParams(search ?? {}).toString()}`} className={className} {...rest}>{children}</a>,
  useSearch: () => fixture.search,
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ signedIn: true, mode: 'real', setMode: vi.fn(), signOut: vi.fn() }) }));
vi.mock('@/components/estim/retention-settings', () => ({ RetentionSettingsCard: () => <div>Radering</div> }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));

const member = (id: string, name: string, email: string, role = 'ägare') => ({ user_id: id, name, email, role });
const companies = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Volt El', active: true, updated_at: '2026-11-01T10:00:00Z', activity: '2026-11-30T10:00:00Z', requests: 12, audit: [{ id: 'e1', event: 'Svar godkänt', actor_name: 'Ada', created_at: '2026-11-30T10:00:00Z' }],
    members: [member('u1', 'Ada Ström', 'ada@volt.test'), member('u2', '', 'bo@volt.test', 'användare')],
    invitations: [{ id: 'i1', email: 'cia@volt.test', role: 'användare', expires_at: '2999-01-01T00:00:00Z', accepted_at: null, revoked_at: null }] },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Ampere AB', active: false, updated_at: '2026-10-01T10:00:00Z', activity: '2026-10-01T10:00:00Z', requests: 1, audit: [], members: [member('u3', 'Dan', 'dan@ampere.test')], invitations: [] },
];

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ManagementPage /></QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.resetAllMocks(); fixture.search = {}; });

describe('administration: companies list and one company at a time', () => {
  it('lists companies by name with their counts and filters to deactivated ones', async () => {
    fixture.load.mockResolvedValue(companies);
    const view = show();
    const links = await view.findAllByRole('link', { name: /medlem/ });
    expect(links.map(link => link.querySelector('b')?.textContent)).toEqual(['Ampere AB', 'Volt El']);
    expect(links.map(link => link.querySelector('small')?.textContent)).toEqual(['1 medlem, 1 förfrågan', '2 medlemmar, 12 förfrågningar']);
    expect(links[0]?.textContent).toContain('Avaktiverat');
    expect(view.getByText('Välj ett företag')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: /Aktiva/ }));
    expect(view.queryByText('Ampere AB')).toBeNull();
    fireEvent.change(view.getByPlaceholderText('Sök företag eller person'), { target: { value: 'dan@' } });
    expect(view.getByText('Inga företag matchar sökningen.')).toBeDefined();
  });

  it('opens the chosen company with members, invitations and events in tabs', async () => {
    fixture.search = { foretag: '11111111-1111-4111-8111-111111111111' };
    fixture.load.mockResolvedValue(companies);
    const view = show();
    expect(await view.findByRole('heading', { name: 'Volt El' })).toBeDefined();
    expect(view.getByRole('tab', { name: /Medlemmar/ }).getAttribute('aria-selected')).toBe('true');
    expect(view.getByText('Ada Ström')).toBeDefined();
    expect(view.getByLabelText('Roll för bo@volt.test')).toBeDefined();
    fireEvent.click(view.getByRole('tab', { name: /Inbjudningar/ }));
    expect(view.getByText('cia@volt.test')).toBeDefined();
    expect(view.getByRole('button', { name: 'Återkalla' })).toBeDefined();
    fireEvent.click(view.getByRole('tab', { name: /Händelser/ }));
    expect(view.getByText('Svar godkänt')).toBeDefined();
  });

  it('invites through the same write path and clears the address after a saved invitation', async () => {
    fixture.search = { foretag: '11111111-1111-4111-8111-111111111111' };
    fixture.load.mockResolvedValue(companies);
    fixture.write.mockResolvedValue({});
    const view = show();
    const input = await view.findByLabelText('Bjud in med e-post');
    fireEvent.change(input, { target: { value: 'ny@volt.test' } });
    const inviteButton = view.getByRole('button', { name: 'Bjud in' });
    expect(inviteButton.textContent).toBe('Bjud in');
    expect(inviteButton.querySelector('svg')).toBeNull();
    fireEvent.click(inviteButton);
    await waitFor(() => expect(fixture.write).toHaveBeenCalledWith({ data: { kind: 'invite', companyId: '11111111-1111-4111-8111-111111111111', email: 'ny@volt.test', role: 'användare' } }));
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''));
    expect(view.getByText('Inbjudan är skickad till ny@volt.test. Hittar personen den inte inom några minuter, be dem kolla skräpposten.')).toBeDefined();
  });

  it('sizes the invite button to match the invite inputs in both v1 and v2 CSS', () => {
    const baseCss = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
    const v2Css = readFileSync(resolve(__dirname, '../styles/v2.css'), 'utf8');
    expect(baseCss).toContain('.team-invite>.prototype-control.btn{height:38px}');
    expect(v2Css).toContain('.ui-v2 .v2-restyle .team-invite .btn { height: 44px; min-height: 44px; border-radius: 12px; }');
    expect(v2Css).toContain('.ui-v2 .v2-restyle .team-invite .btn { height: 38px; min-height: 38px; border-radius: 12px; }');
  });

  it.each([
    ['Du saknar behörighet.', 'Du saknar behörighet'],
    ['Missing Supabase environment variable(s)', 'Administrationen kunde inte läsas'],
  ])('tells a refusal (%s) apart from a failed read', async (message, heading) => {
    fixture.load.mockRejectedValue(new Error(message));
    const view = show();
    expect(await view.findByRole('heading', { name: heading })).toBeDefined();
  });
});
