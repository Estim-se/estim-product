import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ManagementPage } from '@/components/estim/management-page';
import { FeatureTestsPage } from '@/components/estim/test-company';
import { featureTestRows } from '@/lib/test-company-rules';

// Test companies in the administration (main switch TEST_COMPANY). The workspace says whether the switch is on; with
// it off the page is exactly as before. Server functions are fakes.
const fx = vi.hoisted(() => ({
  load: vi.fn(), write: vi.fn(), preview: vi.fn(),
  mark: vi.fn(), create: vi.fn(), tests: vi.fn(), tick: vi.fn(),
  refresh: vi.fn(async () => undefined), navigate: vi.fn(),
  search: {} as { foretag?: string; visa?: string; testkanal?: string },
  data: null as null | Record<string, unknown>,
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
vi.mock('@/lib/access.functions', () => ({ loadManagement: fx.load, manageAccess: fx.write, previewMemberRemoval: fx.preview }));
vi.mock('@/lib/test-company.functions', () => ({ setOwnTestCompany: fx.mark, createTestCompany: fx.create, loadFeatureTests: fx.tests, setFeatureTest: fx.tick }));
vi.mock('@/lib/whatsapp-admin.functions', () => ({ loadWhatsAppAdmin: vi.fn(async () => ({ enabled: false })), manageWhatsAppRequest: vi.fn() }));
vi.mock('@/lib/admin-dashboard.functions', () => ({ loadAdminDashboard: vi.fn(async () => { throw new Error('off'); }) }));
vi.mock('@/lib/invitee-name.functions', () => ({ getInviteeNamesFlag: vi.fn(async () => ({ enabled: false })) }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search, className, ...rest }: { children: ReactNode; to: string; search?: Record<string, string>; className?: string }) =>
    <a href={`${to}?${new URLSearchParams(search ?? {}).toString()}`} className={className} {...rest}>{children}</a>,
  useSearch: () => fx.search,
  useNavigate: () => fx.navigate,
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ signedIn: true, mode: 'real', setMode: vi.fn(), signOut: vi.fn(), refresh: fx.refresh, data: fx.data }) }));
vi.mock('@/components/estim/retention-settings', () => ({ RetentionSettingsCard: () => <div>Radering</div> }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));

const OWN = '11111111-1111-4111-8111-111111111111';
const company = (extra: Record<string, unknown> = {}) => ({
  id: OWN, name: 'Volt El', active: true, updated_at: '2026-11-01T10:00:00Z', activity: '2026-11-30T10:00:00Z', requests: 2, audit: [],
  members: [{ user_id: 'u1', name: 'Ada', email: 'ada@volt.test', role: 'ägare' }], invitations: [], emailConnections: [{ email: 'info@volt.test', provider: 'nylas', status: 'connected' }], ...extra,
});
const on = (extra: Record<string, unknown>) => ({ platform: true, features: { on: [], testCompany: false, testCompanies: true }, ...extra });

function show(node: ReactNode = <ManagementPage />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.clearAllMocks(); fx.search = {}; fx.data = null; });

describe('with TEST_COMPANY off', () => {
  it('shows no button, label, page link or menu item, even for a marked company', async () => {
    fx.data = { platform: true, role: null, company: null };
    fx.load.mockResolvedValue([company({ testCompany: true, pilot: true })]);
    const view = show();
    await view.findByText('Volt El');
    expect(view.queryByText('Nytt testföretag')).toBeNull();
    expect(view.queryByText('Tester')).toBeNull();
    expect(view.queryByText('Testföretag')).toBeNull();
    expect(view.queryByText('Pilot')).toBeNull();
  });

  it('answers the new views with "not on" instead of a form', async () => {
    fx.search = { visa: 'testforetag' };
    fx.load.mockResolvedValue([]);
    const view = show();
    expect(await view.findByText('Testföretag är inte påslaget i den här miljön.')).toBeDefined();
    expect(fx.tests).not.toHaveBeenCalled();
  });
});

describe('with TEST_COMPANY on', () => {
  it('offers "Nytt testföretag" to an admin without a company and labels test companies in the list', async () => {
    fx.data = on({ role: null, company: null });
    fx.load.mockResolvedValue([company({ testCompany: true }), company({ id: '66666666-6666-4666-8666-666666666666', name: 'Ampere AB', testCompany: false, pilot: true })]);
    const view = show();
    const link = await view.findByRole('link', { name: /Nytt testföretag/ });
    expect(link.getAttribute('href')).toContain('visa=testforetag');
    expect(within(view.getByRole('link', { name: /Volt El/ })).getByText('Testföretag')).toBeDefined();
    expect(within(view.getByRole('link', { name: /Ampere AB/ })).getByText('Pilot')).toBeDefined();
    expect(view.getByRole('link', { name: /Tester/ }).getAttribute('href')).toContain('visa=tester');
  });

  it('does not offer it to an admin who already belongs to a company', async () => {
    fx.data = on({ role: 'ägare', company: { id: OWN } });
    fx.load.mockResolvedValue([company()]);
    const view = show();
    await view.findByText('Volt El');
    expect(view.queryByText('Nytt testföretag')).toBeNull();
  });

  it('creates a test company, refreshes the workspace and opens Kanaler', async () => {
    fx.data = on({ role: null, company: null });
    fx.search = { visa: 'testforetag' };
    fx.load.mockResolvedValue([]);
    fx.create.mockResolvedValue({ companyId: OWN });
    const view = show();
    fireEvent.change(await view.findByLabelText('Företagsnamn'), { target: { value: 'Prov AB' } });
    fireEvent.click(view.getByRole('button', { name: /Skapa testföretag/ }));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/kanaler' }));
    expect(fx.create).toHaveBeenCalledWith({ data: { name: 'Prov AB' } });
    expect(fx.refresh).toHaveBeenCalled();
  });

  it('shows the refusal and stays on the form when nothing could be created', async () => {
    fx.data = on({ role: null, company: null });
    fx.search = { visa: 'testforetag' };
    fx.load.mockResolvedValue([]);
    fx.create.mockRejectedValue(new Error('Ditt konto tillhör redan ett företag.'));
    const view = show();
    fireEvent.change(await view.findByLabelText('Företagsnamn'), { target: { value: 'Prov AB' } });
    fireEvent.click(view.getByRole('button', { name: /Skapa testföretag/ }));
    expect(await view.findByText('Ditt konto tillhör redan ett företag.')).toBeDefined();
    expect(fx.navigate).not.toHaveBeenCalled();
  });

  it('converts only the admin\'s own company after a confirmation that lists what stays', async () => {
    fx.data = on({ role: 'ägare', company: { id: OWN } });
    fx.search = { foretag: OWN };
    fx.load.mockResolvedValue([company({ testCompany: false })]);
    fx.mark.mockResolvedValue({ test: true });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const view = show();
    await view.findByRole('heading', { name: 'Volt El' });
    fireEvent.keyDown(view.getByRole('button', { name: 'Åtgärder' }), { key: 'Enter' });
    fireEvent.click(await view.findByRole('menuitem', { name: 'Gör till testföretag' }));
    await waitFor(() => expect(fx.mark).toHaveBeenCalledWith({ data: { companyId: OWN, test: true } }));
    expect(confirm.mock.calls[0]?.[0]).toContain('Inget raderas, flyttas eller kopplas från: 1 medlem');
    expect(confirm.mock.calls[0]?.[0]).toContain('info@volt.test');
    expect(await view.findByText('Volt El är nu ett testföretag.')).toBeDefined();
    expect(fx.refresh).toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('offers no conversion for someone else\'s company', async () => {
    fx.data = on({ role: 'ägare', company: { id: 'another' } });
    fx.search = { foretag: OWN };
    fx.load.mockResolvedValue([company()]);
    const view = show();
    await view.findByRole('heading', { name: 'Volt El' });
    fireEvent.keyDown(view.getByRole('button', { name: 'Åtgärder' }), { key: 'Enter' });
    await view.findByRole('menuitem', { name: 'Avaktivera företaget' });
    expect(view.queryByRole('menuitem', { name: /testföretag/i })).toBeNull();
  });
});

describe('the page "Tester"', () => {
  const listed = {
    SAMTAL_UPPDRAG: { label: 'Uppdrag från samtal', group: 'Samtal', added: '2026-12-10' },
    SAMTAL_OFFERT: { label: 'Offert från samtal', group: 'Samtal', added: '2026-12-14' },
    AVTAL: { label: 'Avtalsmallar', added: '2026-12-12' },
    BILDER: { label: 'Bilder i offerten', added: '2026-12-01' },
  };
  const company = { id: OWN, name: 'Prov AB' };
  const VOLT = '44444444-4444-4444-8444-444444444444', AMP = '55555555-5555-4555-8555-555555555555';
  const companies = [{ id: AMP, name: 'Ampere AB' }, { id: VOLT, name: 'Volt El' }];
  const names = new Map([[OWN, 'Prov AB'], [VOLT, 'Volt El'], [AMP, 'Ampere AB']]);
  const panel = (env: Record<string, string> = {}, ticks: { company_id: string; flag: string; enabled_at: string }[] = [], own: typeof company | null = company, events: unknown[] = []) =>
    ({ enabled: true, sqlMissing: false, company: own, companies, events, rows: featureTestRows(listed, env, ticks, own?.id ?? null, names) });
  const openGroups = (view: ReturnType<typeof show>) => { for (const group of view.container.querySelectorAll('details')) group.open = true; };
  const labels = (view: ReturnType<typeof show>) => { openGroups(view); return view.getAllByRole('checkbox').map(box => box.closest('li')?.querySelector('b')?.textContent); };

  it('starts every group closed and stores the channel filter in the address', async () => {
    fx.tests.mockResolvedValue(panel());
    const view = show(<FeatureTestsPage />);
    await view.findByText('Prov AB');
    expect(view.container.querySelectorAll('details')).toHaveLength(2);
    expect([...view.container.querySelectorAll('details')].every(group => !group.open)).toBe(true);
    fireEvent.change(view.getByLabelText('Visa'), { target: { value: 'email' } });
    const call = fx.navigate.mock.calls[0]?.[0];
    expect(call.replace).toBe(true);
    expect(call.search({ visa: 'tester', foretag: OWN })).toEqual({ visa: 'tester', foretag: OWN, testkanal: 'email' });
    expect(fx.tick).not.toHaveBeenCalled();
  });

  it('reads the filter from the address and leaves no empty groups', async () => {
    fx.search = { visa: 'tester', testkanal: 'email' };
    fx.tests.mockResolvedValue(panel());
    const view = show(<FeatureTestsPage />);
    expect(await view.findByText('Inga tester matchar sökningen och filtret.')).toBeDefined();
    expect(view.container.querySelectorAll('details')).toHaveLength(0);
  });

  it('says Live is set in the secrets, groups flags and sorts newest first, oldest first or A–Ö', async () => {
    fx.tests.mockResolvedValue(panel({ AVTAL: 'live', BILDER: 'off' }));
    const view = show(<FeatureTestsPage />);
    expect(await view.findByText('Hemligheten i Lovable → Secrets bestämmer:')).toBeDefined();
    expect(view.getAllByRole('listitem').map(item => item.textContent)).toEqual(expect.arrayContaining([
      'test: du väljer här vilka företag som får funktionen, alltså ditt testföretag och pilotföretag.',
      'live: på för alla kunder.', 'off: av för alla, vad som än är valt här.',
    ]));
    expect(view.getByText('Pilotföretagen märker inte att de är piloter, de ser bara funktionen.')).toBeDefined();
    expect(view.getByText('Prov AB').closest('p')?.textContent).toContain('Bockarna gäller ditt testföretag Prov AB');
    openGroups(view);
    expect(view.getByRole('heading', { level: 2, name: 'Samtal' })).toBeDefined();
    expect(view.getByRole('heading', { level: 2, name: 'Övriga funktioner' })).toBeDefined();
    expect(labels(view)).toEqual(['Offert från samtal', 'Uppdrag från samtal', 'Avtalsmallar', 'Bilder i offerten']);
    fireEvent.change(view.getByLabelText('Sortera'), { target: { value: 'aldst' } });
    expect(labels(view)).toEqual(['Bilder i offerten', 'Uppdrag från samtal', 'Offert från samtal', 'Avtalsmallar']);
    fireEvent.change(view.getByLabelText('Sortera'), { target: { value: 'namn' } });
    expect(labels(view)).toEqual(['Avtalsmallar', 'Bilder i offerten', 'Offert från samtal', 'Uppdrag från samtal']);
    fireEvent.change(view.getByPlaceholderText('Sök namn, beskrivning, grupp eller företag'), { target: { value: 'samtal' } });
    expect(labels(view)).toEqual(['Offert från samtal', 'Uppdrag från samtal']);
  });

  it('locks live and off, and ticks the others at once, going back if the save fails', async () => {
    fx.tests.mockResolvedValue(panel({ AVTAL: 'live', BILDER: 'off' }));
    const view = show(<FeatureTestsPage />);
    const box = async (label: string) => { const text = await view.findByText(label); openGroups(view); return within(text.closest('li')!).getByRole('checkbox') as HTMLInputElement; };
    expect((await box('Avtalsmallar')).disabled).toBe(true);
    expect((await box('Avtalsmallar')).checked).toBe(true);
    expect((await box('Bilder i offerten')).disabled).toBe(true);
    expect((await box('Bilder i offerten')).checked).toBe(false);
    expect(view.getByText('Live för alla (Secrets)')).toBeDefined();
    expect(view.getByText('Avstängd i Secrets')).toBeDefined();

    let fail: (e: Error) => void = () => {};
    fx.tick.mockImplementation(() => new Promise((_ok, bad) => { fail = bad; }));
    fireEvent.click(await box('Offert från samtal'));
    await waitFor(async () => expect((await box('Offert från samtal')).checked).toBe(true));
    expect(fx.tick).toHaveBeenCalledWith({ data: { name: 'SAMTAL_OFFERT', on: true, companyId: OWN } });
    fail(new Error('Bocken kunde inte sparas.'));
    expect(await view.findByText('Bocken kunde inte sparas.')).toBeDefined();
    await waitFor(async () => expect((await box('Offert från samtal')).checked).toBe(false));
  });

  it('adds and removes pilot companies per flag, and shows the admin-only history', async () => {
    fx.tests.mockResolvedValue(panel({}, [{ company_id: VOLT, flag: 'AVTAL', enabled_at: '2026-12-13T09:00:00Z' }], company,
      [{ at: '2026-12-13T09:00:00Z', flag: 'AVTAL', label: 'Avtalsmallar', company: 'Volt El', enabled: true, actor: 'Dennis' }]));
    fx.tick.mockResolvedValue({});
    const view = show(<FeatureTestsPage />);
    await view.findByText('Avtalsmallar', { selector: 'b' }); openGroups(view);
    const row = within(view.getByText('Avtalsmallar', { selector: 'b' }).closest('li')!);
    expect(row.getByText('Volt El')).toBeDefined();
    fireEvent.click(row.getByRole('button', { name: 'Stäng av Avtalsmallar för Volt El' }));
    await waitFor(() => expect(fx.tick).toHaveBeenCalledWith({ data: { name: 'AVTAL', on: false, companyId: VOLT } }));
    // The choices are locked while a save is running; the list is read again afterwards.
    await waitFor(() => expect((row.getByLabelText('Lägg till pilotföretag för Avtalsmallar') as HTMLSelectElement).disabled).toBe(false));
    fireEvent.change(row.getByLabelText('Lägg till pilotföretag för Avtalsmallar'), { target: { value: AMP } });
    await waitFor(() => expect(fx.tick).toHaveBeenCalledWith({ data: { name: 'AVTAL', on: true, companyId: AMP } }));
    expect(view.getByRole('heading', { name: 'Senaste ändringar' })).toBeDefined();
    expect(view.getByText('På: Avtalsmallar för Volt El, av Dennis')).toBeDefined();
    expect(view.getByText(/Bara plattformsadmin ser historiken/)).toBeDefined();
  });

  it('finds a flag by its pilot company and offers no pilots for a flag set to live or off', async () => {
    fx.tests.mockResolvedValue(panel({ BILDER: 'off' }, [{ company_id: VOLT, flag: 'SAMTAL_UPPDRAG', enabled_at: '2026-12-13T09:00:00Z' }]));
    const view = show(<FeatureTestsPage />);
    await view.findByText('Bilder i offerten');
    expect(view.queryByLabelText('Lägg till pilotföretag för Bilder i offerten')).toBeNull();
    fireEvent.change(view.getByPlaceholderText('Sök namn, beskrivning, grupp eller företag'), { target: { value: 'volt' } });
    expect(labels(view)).toEqual(['Uppdrag från samtal']);
  });

  it('locks every box and says how to get a test company when the admin has none', async () => {
    fx.tests.mockResolvedValue(panel({}, [], null));
    const view = show(<FeatureTestsPage />);
    expect(await view.findByText(/Du har inget aktivt testföretag/)).toBeDefined();
    openGroups(view);
    expect(view.getAllByRole('checkbox').every(box => (box as HTMLInputElement).disabled)).toBe(true);
  });

  it('says so when nothing is listed yet, and when the switch is off', async () => {
    fx.tests.mockResolvedValue({ enabled: true, sqlMissing: false, company, companies, events: [], rows: [] });
    const empty = show(<FeatureTestsPage />);
    expect(await empty.findByText(/Inga funktioner har testläge ännu/)).toBeDefined();
    cleanup();
    fx.tests.mockResolvedValue({ enabled: false });
    const off = show(<FeatureTestsPage />);
    expect(await off.findByText('Testföretag är inte påslaget i den här miljön.')).toBeDefined();
  });
});
