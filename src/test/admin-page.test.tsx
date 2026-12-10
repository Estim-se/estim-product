import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ManagementPage, TeamSettings } from '@/components/estim/management-page';
import { EMPTY_DASHBOARD_HEALTH, type AdminDashboardHealth } from '@/lib/admin-dashboard';

const fixture = vi.hoisted(() => ({
  load: vi.fn(), write: vi.fn(), preview: vi.fn(), names: vi.fn(), waWrite: vi.fn(),
  wa: vi.fn(async () => ({ enabled: false }) as Record<string, unknown>),
  health: vi.fn(async (): Promise<AdminDashboardHealth> => ({
    expiredEmails: [], failedWhatsApp: [], onboardings: [],
    retention: { enabled: false, accounts: false, companies: false, accountDeletionEnabled: false, companyDeletionEnabled: false, waiting: { accounts: 0, companies: 0 } },
  })),
  search: {} as { foretag?: string; visa?: 'nytt' | 'radering' },
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
vi.mock('@/lib/access.functions', () => ({ loadManagement: fixture.load, manageAccess: fixture.write, previewMemberRemoval: fixture.preview }));
// WhatsApp onboarding is a server flag, off by default: the admin panel reads { enabled: false } and stays hidden.
vi.mock('@/lib/whatsapp-admin.functions', () => ({ loadWhatsAppAdmin: fixture.wa, manageWhatsAppRequest: fixture.waWrite }));
vi.mock('@/lib/admin-dashboard.functions', () => ({ loadAdminDashboard: fixture.health }));
vi.mock('@/lib/invitee-name.functions', () => ({ getInviteeNamesFlag: fixture.names }));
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
afterEach(() => { cleanup(); vi.resetAllMocks(); fixture.wa.mockResolvedValue({ enabled: false }); fixture.health.mockResolvedValue(EMPTY_DASHBOARD_HEALTH); fixture.search = {}; });

describe('administration: companies list and one company at a time', () => {
  it('lists active companies first, groups deactivated companies under their own heading, and filters properly', async () => {
    fixture.load.mockResolvedValue(companies);
    const view = show();
    const links = await view.findAllByRole('link', { name: /medlem/ });
    expect(links.map(link => link.querySelector('b')?.textContent)).toEqual(['Volt El', 'Ampere AB']);
    expect(links.map(link => link.querySelector('small')?.textContent)).toEqual(['2 medlemmar, 12 förfrågningar', '1 medlem, 1 förfrågan']);
    expect(links[1]?.textContent).toContain('Avaktiverat');
    expect(view.getByRole('heading', { level: 2, name: /Avaktiverade företag/ })).toBeDefined();
    expect(view.getByText('Välj ett företag')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: /Aktiva/ }));
    expect(view.queryByText('Ampere AB')).toBeNull();
    expect(view.queryByRole('heading', { level: 2, name: /Avaktiverade företag/ })).toBeNull();
    fireEvent.change(view.getByPlaceholderText('Sök företag eller person'), { target: { value: 'dan@' } });
    expect(view.getByText('Inga företag matchar sökningen.')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: /Avaktiverade/ }));
    expect(view.getByRole('heading', { level: 2, name: /Avaktiverade företag/ })).toBeDefined();
    expect(view.getByText('Ampere AB')).toBeDefined();
  });

  it('opens the chosen company with members, invitations and events in tabs', async () => {
    fixture.search = { foretag: '11111111-1111-4111-8111-111111111111' };
    fixture.load.mockResolvedValue(companies);
    const view = show();
    expect(await view.findByRole('heading', { name: 'Volt El' })).toBeDefined();
    expect(view.getByRole('tab', { name: /Inkomna ärenden/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(view.getByRole('tab', { name: /Medlemmar/ }));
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
    fireEvent.click(await view.findByRole('tab', { name: /Medlemmar/ }));
    const input = await view.findByLabelText('Bjud in med e-post');
    fireEvent.change(input, { target: { value: 'ny@volt.test' } });
    const inviteButton = view.getByRole('button', { name: 'Bjud in' });
    expect(inviteButton.textContent).toBe('Bjud in');
    expect(inviteButton.querySelector('svg')).toBeNull();
    fireEvent.click(inviteButton);
    await waitFor(() => expect(fixture.write).toHaveBeenCalledWith({ data: { kind: 'invite', companyId: '11111111-1111-4111-8111-111111111111', email: 'ny@volt.test', role: 'användare' } }));
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''));
    const status = view.getByRole('status');
    expect(status.textContent).toBe('Inbjudan är skickad till ny@volt.test. Hittar personen den inte inom några minuter, be dem kolla skräpposten.');
    const form = input.closest('form');
    expect(form?.nextElementSibling).toBe(status);
  });

  it('opens the selected company requests first and preserves their actions in requests and connections', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    fixture.search = { foretag: companyId };
    fixture.load.mockResolvedValue(companies);
    fixture.waWrite.mockResolvedValue({});
    fixture.wa.mockResolvedValue({
      enabled: true,
      requests: [
        { id: 'req-volt', companyId, companyName: 'Volt El', phone: '+46700000001', displayName: 'Volt', createdAt: '2026-12-07T08:16:00Z', status: 'requested' },
        { id: 'req-ampere', companyId: '22222222-2222-4222-8222-222222222222', companyName: 'Ampere AB', phone: '+46700000002', displayName: 'Ampere', createdAt: '2026-12-07T08:16:00Z', status: 'requested' },
      ],
      companies: [{ companyId, phoneNumberId: null, requestStatus: 'requested' }],
    });
    const view = show();
    await view.findByText('+46700000001 · Volt');
    expect(view.queryByText('+46700000002 · Ampere')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Markera pågår' }));
    await waitFor(() => expect(fixture.waWrite).toHaveBeenCalledWith({ data: { kind: 'in_progress', id: 'req-volt' } }));
    fireEvent.click(view.getByRole('tab', { name: /Kanaler/ }));
    expect(view.getByText('+46700000001 · Volt')).toBeDefined();
    expect(view.queryByText('+46700000002 · Ampere')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Markera pågår' }));
    await waitFor(() => expect(fixture.waWrite).toHaveBeenCalledTimes(2));
    fireEvent.click(view.getByRole('tab', { name: /Inbjudningar/ }));
    expect(view.queryByRole('button', { name: 'Markera pågår' })).toBeNull();
    expect(view.getByText('cia@volt.test')).toBeDefined();
  });

  it('shows the already-member invite message right under "Bjud in med e-post" inside the Medlemmar card', async () => {
    fixture.load.mockResolvedValue([companies[0]]);
    fixture.write.mockRejectedValue(new Error('Adressen tillhör redan ett företag i estim.'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><TeamSettings companyId={companies[0]!.id} enabled={true} /></QueryClientProvider>);
    const input = await view.findByLabelText('Bjud in med e-post');
    fireEvent.change(input, { target: { value: 'other@volt.test' } });
    fireEvent.click(view.getByRole('button', { name: 'Bjud in' }));
    const status = await view.findByRole('status');
    expect(status.textContent).toBe('Adressen tillhör redan ett företag i estim.');
    const form = input.closest('form');
    expect(form?.nextElementSibling).toBe(status);
    expect(form?.closest('section.card')?.contains(status)).toBe(true);
  });

  it('shows only the selected company mailbox without requiring WhatsApp or changing any connection', async () => {
    fixture.search = { foretag: '11111111-1111-4111-8111-111111111111' };
    fixture.load.mockResolvedValue(companies.map(company => ({ ...company, emailConnections: [{
      email: company.name === 'Volt El' ? 'info@volt.test' : 'info@ampere.test', provider: 'google', status: 'active',
    }] })));
    const view = show();
    fireEvent.click(await view.findByRole('tab', { name: /Kanaler/ }));
    expect(view.getByText('info@volt.test')).toBeDefined();
    expect(view.queryByText('info@ampere.test')).toBeNull();
    expect(fixture.write).not.toHaveBeenCalled();
    expect(fixture.waWrite).not.toHaveBeenCalled();
  });

  it.each([null, []])('distinguishes an unreadable mailbox (%s) from a successful empty read', async emailConnections => {
    fixture.search = { foretag: '11111111-1111-4111-8111-111111111111' };
    fixture.load.mockResolvedValue(companies.map(company => ({ ...company, emailConnections })));
    const view = show();
    fireEvent.click(await view.findByRole('tab', { name: /Kanaler/ }));
    expect(view.queryByRole('alert') !== null).toBe(emailConnections === null);
  });

  it('with INVITEE_NAMES on, sends the typed name and explains that a blank name is typed by the person', async () => {
    fixture.search = { foretag: '11111111-1111-4111-8111-111111111111' };
    fixture.load.mockResolvedValue(companies);
    fixture.write.mockResolvedValue({});
    fixture.names.mockResolvedValue({ enabled: true });
    const view = show();
    fireEvent.click(await view.findByRole('tab', { name: /Medlemmar/ }));
    const name = await view.findByLabelText('Namn (valfritt)');
    const hint = view.getByText('Lämnas namnet tomt fyller personen i det själv.');
    expect(name.getAttribute('aria-describedby')).toBe(hint.id);
    fireEvent.change(view.getByLabelText('Bjud in med e-post'), { target: { value: 'ny@volt.test' } });
    fireEvent.change(name, { target: { value: 'Nora Ny' } });
    fireEvent.click(view.getByRole('button', { name: 'Bjud in' }));
    await waitFor(() => expect(fixture.write).toHaveBeenCalledWith({ data: { kind: 'invite', companyId: '11111111-1111-4111-8111-111111111111', email: 'ny@volt.test', role: 'användare', name: 'Nora Ny' } }));
    await waitFor(() => expect((name as HTMLInputElement).value).toBe(''));
  });

  it('shows no name field or hint while INVITEE_NAMES is off', async () => {
    fixture.search = { foretag: '11111111-1111-4111-8111-111111111111' };
    fixture.load.mockResolvedValue(companies);
    fixture.names.mockResolvedValue({ enabled: false });
    const view = show();
    fireEvent.click(await view.findByRole('tab', { name: /Medlemmar/ }));
    await view.findByLabelText('Bjud in med e-post');
    await waitFor(() => expect(fixture.names).toHaveBeenCalled());
    expect(view.queryByLabelText('Namn (valfritt)')).toBeNull();
    expect(view.queryByText('Lämnas namnet tomt fyller personen i det själv.')).toBeNull();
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

  it('shows Dashboard heading, Inkomna ärenden with WhatsApp – Förfrågan, open-case badge in sidebar, and Dashboard link from a company', async () => {
    fixture.load.mockResolvedValue(companies);
    fixture.wa.mockResolvedValue({
      enabled: true,
      requests: [{
        id: 'req-1', companyId: companies[0]!.id, companyName: 'Volt El',
        phone: '+46700000000', displayName: 'Volt El', createdAt: '2026-12-07T08:16:00Z', status: 'requested',
      }],
      companies: [{ companyId: companies[0]!.id, phoneNumberId: null, requestStatus: 'requested' }],
    });
    const view = show();
    expect(await view.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeDefined();
    expect(await view.findByRole('heading', { level: 2, name: 'Inkomna ärenden' })).toBeDefined();
    expect(view.getByText('WhatsApp – Förfrågan')).toBeDefined();
    const voltLink = view.getAllByRole('link', { name: /Volt El/ }).find(a => a.classList.contains('admin-company-link'));
    expect(voltLink?.textContent).toContain('1 ärende');
    const dashLink = view.getByRole('link', { name: /Dashboard/ });
    expect(dashLink.getAttribute('aria-current')).toBe('page');

    // Inside a company view, the Dashboard link in the left column stays available to navigate back.
    cleanup();
    fixture.search = { foretag: companies[0]!.id };
    const companyView = show();
    expect(await companyView.findByRole('heading', { level: 1, name: 'Volt El' })).toBeDefined();
    const dashLinks = companyView.getAllByRole('link', { name: /Dashboard/ });
    expect(dashLinks.length).toBeGreaterThanOrEqual(1);
    expect(dashLinks.some(l => l.classList.contains('admin-dash-link') && l.getAttribute('href') === '/admin?')).toBe(true);
  });

  it('renders the scrolling jump bar and all dashboard sections (onboardings, deletions, health signals, events)', async () => {
    fixture.load.mockResolvedValue([
      ...companies,
      {
        id: '33333333-3333-4333-8333-333333333333', name: 'Ny El AB', active: true,
        updated_at: '2026-12-01T10:00:00Z', activity: '2026-12-01T10:00:00Z', requests: 0,
        audit: [], members: [], invitations: [],
      },
      {
        id: '44444444-4444-4444-8444-444444444444', name: 'Gamla El AB', active: false,
        updated_at: '2026-10-01T10:00:00Z', activity: '2026-10-01T10:00:00Z', requests: 0,
        audit: [], members: [], invitations: [],
        mailboxConnected: true, mailboxText: 'E-posten är fortfarande kopplad.',
        deletionText: 'Raderas om 12 dagar.',
      },
    ]);
    fixture.health.mockResolvedValue({
      expiredEmails: [{ companyId: companies[0]!.id, email: 'info@volt.test', provider: 'google' }],
      failedWhatsApp: [{ id: 'f1', companyId: '33333333-3333-4333-8333-333333333333', phone: '+46701112233', displayName: 'Ny El', failureReason: 'code_not_received', createdAt: '2026-12-06T10:00:00Z' }],
      onboardings: [{ companyId: '33333333-3333-4333-8333-333333333333', status: 'draft', followUpAt: '2020-01-01', contactName: 'Eva', contactPhone: '070-123', preferredMethod: 'phone' }],
      retention: { enabled: true, accounts: true, companies: true, accountDeletionEnabled: false, companyDeletionEnabled: true, waiting: { accounts: 3, companies: 1 } },
    });
    const view = show();
    expect(await view.findByRole('navigation', { name: 'Hoppa till' })).toBeDefined();
    expect(await view.findByText('E-post – Koppling har gått ut')).toBeDefined();
    expect(view.getByText('E-post – Kvar efter avaktivering')).toBeDefined();
    expect(view.getByText('WhatsApp – Misslyckad anslutning')).toBeDefined();
    expect(view.getByRole('heading', { level: 2, name: 'Pågående onboardings' })).toBeDefined();
    expect(view.getByRole('heading', { level: 2, name: 'Pågående raderingar' })).toBeDefined();
    expect(view.getByRole('heading', { level: 2, name: 'Företag att se över' })).toBeDefined();
    expect(view.getByRole('heading', { level: 2, name: 'Senaste händelser' })).toBeDefined();
    expect(view.getByText('Raderas om 12 dagar.')).toBeDefined();
    const nyElSidebar = view.getAllByRole('link', { name: /Ny El AB/ }).find(a => a.classList.contains('admin-company-link'));
    expect(nyElSidebar?.textContent).toContain('Onboarding');
    expect(nyElSidebar?.textContent).toContain('1 ärende');
  });

  it('offers permanent deletion only for deactivated companies and requires exact company name confirmation', async () => {
    fixture.search = { foretag: companies[1]!.id };
    fixture.load.mockResolvedValue(companies);
    fixture.write.mockResolvedValue({});
    const view = show();
    expect(await view.findByRole('heading', { level: 1, name: 'Ampere AB' })).toBeDefined();
    fireEvent.keyDown(view.getByRole('button', { name: 'Åtgärder' }), { key: 'Enter' });
    const deleteItem = await view.findByRole('menuitem', { name: 'Radera företag permanent' });
    fireEvent.click(deleteItem);
    const confirmInput = await view.findByLabelText('Skriv Ampere AB för att bekräfta');
    const confirmBtn = view.getByRole('button', { name: 'Radera permanent' }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    fireEvent.change(confirmInput, { target: { value: 'Ampere' } });
    expect(confirmBtn.disabled).toBe(true);
    fireEvent.change(confirmInput, { target: { value: 'Ampere AB' } });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(fixture.write).toHaveBeenCalledWith({
      data: { kind: 'delete-company', companyId: companies[1]!.id, confirmName: 'Ampere AB' },
    }));
  });

  it('shows why a permanent deletion was refused as a notice', async () => {
    fixture.search = { foretag: companies[1]!.id };
    fixture.load.mockResolvedValue(companies);
    fixture.write.mockRejectedValue(new Error('Företaget kan inte raderas eftersom det har Samtal-data.'));
    const view = show();
    expect(await view.findByRole('heading', { level: 1, name: 'Ampere AB' })).toBeDefined();
    expect(view.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(view.getByRole('button', { name: 'Åtgärder' }), { key: 'Enter' });
    fireEvent.click(await view.findByRole('menuitem', { name: 'Radera företag permanent' }));
    fireEvent.change(await view.findByLabelText('Skriv Ampere AB för att bekräfta'), { target: { value: 'Ampere AB' } });
    fireEvent.click(view.getByRole('button', { name: 'Radera permanent' }));
    const notice = await view.findByRole('alert');
    expect(notice.textContent).toBe('Företaget kan inte raderas eftersom det har Samtal-data.');
    expect(view.getByRole('heading', { level: 1, name: 'Ampere AB' })).toBeDefined();
  });
});
