import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Admin onboarding wizard (ONBOARDING_V2 + VITE_NEW_UI) with mocked server functions.
const fx = vi.hoisted(() => ({
  get: vi.fn(), start: vi.fn(), saveStep: vi.fn(), markStep: vi.fn(), saveAdmin: vi.fn(), send: vi.fn(), phone: vi.fn(), cleanup: vi.fn(),
  prepare: vi.fn(), confirm: vi.fn(), removeFile: vi.fn(), whatsapp: vi.fn(), flag: vi.fn(), list: vi.fn(), load: vi.fn(), names: vi.fn(),
  search: {} as { foretag?: string; visa?: 'nytt' | 'radering' },
  anbud: true,
  priceOffer: false,
}));
vi.mock('@/lib/autoreply-price.functions', () => ({ saveAutoReplyPriceKinds: vi.fn(), getAutoReplyPriceAvailable: async () => ({ enabled: fx.priceOffer }), getAutoReplyPrice: vi.fn(), saveAutoReplyPrice: vi.fn() }));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/onboarding.functions', () => ({
  adminGetOnboarding: fx.get, adminStartOnboarding: fx.start, adminSaveOnboardingStep: fx.saveStep, adminMarkOnboardingStep: fx.markStep, adminSaveOnboardingAdmin: fx.saveAdmin,
  adminSendToCustomer: fx.send, adminApplyApprovedOnPhone: fx.phone, adminCleanupOnboardingUploads: fx.cleanup,
  adminPrepareOnboardingUpload: fx.prepare, adminUploadOnboardingFile: fx.confirm, adminRemoveOnboardingFile: fx.removeFile, adminRequestOnboardingWhatsApp: fx.whatsapp,
  getOnboardingFlag: fx.flag, adminListOnboardings: fx.list,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ uploadToSignedUrl: vi.fn() }) } } }));
vi.mock('@/lib/invitee-name.functions', () => ({ getInviteeNamesFlag: fx.names }));
vi.mock('@/components/estim/whatsapp-admin', () => ({
  STATUS_TEXT: { requested: 'Begärd', in_progress: 'Pågår', connected: 'Ansluten', failed: 'Misslyckad', cancelled: 'Avbruten' },
  useWhatsAppAdmin: () => ({ data: null, busy: false, message: '', act: vi.fn() }),
  CompanyWhatsApp: () => null, WhatsAppRequestsPanel: () => null, WhatsAppRequestCard: () => null,
}));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => true }));
vi.mock('@/lib/access.functions', () => ({ loadManagement: fx.load, manageAccess: vi.fn(), previewMemberRemoval: vi.fn() }));
vi.mock('@/lib/admin-dashboard.functions', () => ({
  loadAdminDashboard: vi.fn(async () => ({
    expiredEmails: [], failedWhatsApp: [], onboardings: [],
    retention: { enabled: false, accounts: false, companies: false, accountDeletionEnabled: false, companyDeletionEnabled: false, waiting: { accounts: 0, companies: 0 } },
  })),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search }: { children: ReactNode; to: string; search?: Record<string, string> }) => <a href={`${to}?${new URLSearchParams(search ?? {}).toString()}`}>{children}</a>,
  useSearch: () => fx.search, useNavigate: () => vi.fn(), useBlocker: () => ({ status: 'idle' }),
}));
// ANBUD_ENABLED as loadWorkspace reports it; on by default here so the existing step numbers stay.
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ signedIn: true, mode: 'real', setMode: vi.fn(), signOut: vi.fn(), data: { anbudEnabled: fx.anbud } }) }));
vi.mock('@/components/estim/retention-settings', () => ({ RetentionSettingsCard: () => null }));
vi.mock('@/components/estim/logo', () => ({ Logo: () => null }));

import { OnboardingAdminWizard } from '@/components/estim/onboarding-admin-wizard';
import { ManagementPage } from '@/components/estim/management-page';

const CID = '00000000-0000-4000-8000-0000000000c1';
const loaded = {
  companyId: CID, companyName: 'Elfirma Norr AB', status: 'draft', steps: { team: { status: 'prepared' } },
  draft: { team: [{ email: 'anna@elfirmanorr.se', role: 'ägare' }, { email: 'johan@elfirmanorr.se', role: 'användare' }] },
  admin: { internal_notes: '', contact_name: null, contact_phone: null, preferred_method: null, follow_up_at: null }, files: [], whatsapp: null,
  invitations: { sent: [], failed: [] },
};
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
afterEach(() => { cleanup(); vi.resetAllMocks(); fx.search = {}; fx.anbud = true; fx.priceOffer = false; });

function openWizard() {
  fx.get.mockResolvedValue(loaded); fx.cleanup.mockResolvedValue({ ok: true });
  return wrap(<OnboardingAdminWizard companyId={CID} onClose={vi.fn()} />);
}
const goTo = async (view: ReturnType<typeof render>, title: string) => {
  fireEvent.click(await view.findByRole('button', { name: new RegExp(`^\\d?\\s*${title}`) }));
  return view.findByRole('heading', { level: 1, name: title });
};

describe('admin onboarding wizard', () => {
  it.each(['', '0', '400', '30.5'])('blocks invalid quote validity %s and allows correction before saving', async value => {
    fx.flag.mockResolvedValue({ enabled: true, quoteProfileEnabled: true }); fx.saveStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    await goTo(view, 'Företagsuppgifter');
    const field = await view.findByLabelText('Giltighetstid (dagar)');
    fireEvent.change(field, { target: { value } });
    expect((field as HTMLInputElement).value).toBe(value);
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await view.findByRole('alert');
    expect(fx.saveStep).not.toHaveBeenCalled();
    expect(fx.phone).not.toHaveBeenCalled();
    expect(fx.send).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '30' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.saveStep).toHaveBeenCalledWith({ data: { companyId: CID, step: 'company', values: expect.objectContaining({ quote_profile: expect.objectContaining({ validity_days: 30 }) }) } }));
  });
  it('saves optional quote details in the staged company step', async () => {
    fx.flag.mockResolvedValue({ enabled: true, quoteProfileEnabled: true });
    fx.saveStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    await goTo(view, 'Företagsuppgifter');
    fireEvent.change(await view.findByLabelText('Organisationsnummer'), { target: { value: '556123-4567' } });
    fireEvent.change(view.getByLabelText(/^E-post på offerter/), { target: { value: 'offert@firma.se' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.saveStep).toHaveBeenCalledWith({ data: { companyId: CID, step: 'company', values: { signature: '', reply_to_email: 'offert@firma.se', quote_profile: { org_nr: '556123-4567', phone: null, address: null, validity_days: 30, terms_text: null } } } }));
    expect(fx.phone).not.toHaveBeenCalled();
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('navigates steps with Hoppa över and Tillbaka, and shows each status', async () => {
    const view = openWizard();
    expect(await view.findByText('Steg 1 av 9')).toBeDefined();
    expect(await view.findByDisplayValue('anna@elfirmanorr.se')).toBeDefined();
    expect(view.getByText('Förberett')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Hoppa över' }));
    expect(view.getByText('Steg 2 av 9')).toBeDefined();
    expect(view.getByRole('heading', { level: 1, name: 'Företagsuppgifter' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Tillbaka' }));
    expect(view.getByText('Steg 1 av 9')).toBeDefined();
  });

  it('Spara och fortsätt saves the step and moves on', async () => {
    fx.saveStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    await view.findByDisplayValue('anna@elfirmanorr.se');
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.saveStep).toHaveBeenCalledWith({ data: { companyId: CID, step: 'team', values: [{ email: 'anna@elfirmanorr.se', role: 'ägare' }, { email: 'johan@elfirmanorr.se', role: 'användare' }] } }));
    expect(await view.findByText('Steg 2 av 9')).toBeDefined();
  });

  it('a new company is created by step 1 without sending invitations', async () => {
    fx.start.mockResolvedValue({ companyId: CID }); fx.get.mockResolvedValue(loaded); fx.cleanup.mockResolvedValue({ ok: true });
    const view = wrap(<OnboardingAdminWizard onClose={vi.fn()} />);
    fireEvent.change(view.getByLabelText('Företagsnamn'), { target: { value: 'Elfirma Norr AB' } });
    fireEvent.change(view.getByLabelText('Ägarens e-post'), { target: { value: 'anna@elfirmanorr.se' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.start).toHaveBeenCalledWith({ data: { companyName: 'Elfirma Norr AB', owner: { email: 'anna@elfirmanorr.se' }, members: [] } }));
    expect(fx.send).not.toHaveBeenCalled(); expect(fx.phone).not.toHaveBeenCalled();
  });

  it('with INVITEE_NAMES on, names typed for the owner and others go with the new company', async () => {
    fx.names.mockResolvedValue({ enabled: true });
    fx.start.mockResolvedValue({ companyId: CID }); fx.get.mockResolvedValue(loaded); fx.cleanup.mockResolvedValue({ ok: true });
    const view = wrap(<OnboardingAdminWizard onClose={vi.fn()} />);
    fireEvent.change(view.getByLabelText('Företagsnamn'), { target: { value: 'Elfirma Norr AB' } });
    fireEvent.change(view.getByLabelText('Ägarens e-post'), { target: { value: 'anna@elfirmanorr.se' } });
    // The hint sits in the field's label, so its accessible name starts with the label text.
    fireEvent.change(await view.findByLabelText(/^Ägarens namn/), { target: { value: ' Anna Norr ' } });
    expect(view.getByText('Står i inbjudan till medarbetarna och fylls i när ägaren skapar sitt konto.')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Lägg till person' }));
    fireEvent.change(view.getByLabelText('E-post för person 1'), { target: { value: 'johan@elfirmanorr.se' } });
    fireEvent.change(view.getByLabelText('Namn för person 1 (valfritt)'), { target: { value: 'Johan' } });
    fireEvent.click(view.getByRole('button', { name: 'Lägg till person' }));
    fireEvent.change(view.getByLabelText('E-post för person 2'), { target: { value: 'eva@elfirmanorr.se' } });
    expect(view.getAllByText('Lämnas namnet tomt fyller personen i det själv.')).toHaveLength(1);
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.start).toHaveBeenCalledWith({ data: { companyName: 'Elfirma Norr AB', owner: { email: 'anna@elfirmanorr.se', name: 'Anna Norr' }, members: [{ email: 'johan@elfirmanorr.se', role: 'användare', name: 'Johan' }, { email: 'eva@elfirmanorr.se', role: 'användare' }] } }));
  });

  it("with INVITEE_NAMES on, the owner's name is required before the company is created", async () => {
    fx.names.mockResolvedValue({ enabled: true });
    const view = wrap(<OnboardingAdminWizard onClose={vi.fn()} />);
    fireEvent.change(view.getByLabelText('Företagsnamn'), { target: { value: 'Elfirma Norr AB' } });
    fireEvent.change(view.getByLabelText('Ägarens e-post'), { target: { value: 'anna@elfirmanorr.se' } });
    fireEvent.change(await view.findByLabelText(/^Ägarens namn/), { target: { value: '   ' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    expect((await view.findByRole('alert')).textContent).toBe('Ange ägarens namn.');
    expect(fx.start).not.toHaveBeenCalled();
  });

  it('shows no name fields while INVITEE_NAMES is off', async () => {
    fx.names.mockResolvedValue({ enabled: false });
    const view = openWizard();
    await view.findByDisplayValue('anna@elfirmanorr.se');
    await waitFor(() => expect(fx.names).toHaveBeenCalled());
    expect(view.queryByLabelText(/^Ägarens namn/)).toBeNull();
    expect(view.queryByLabelText(/Namn för person/)).toBeNull();
    expect(view.queryByText('Lämnas namnet tomt fyller personen i det själv.')).toBeNull();
  });

  it('marks the admin-only step and allows configuring full AI auto-reply settings', async () => {
    fx.saveStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    expect(await view.findByText('Endast estim')).toBeDefined();
    await goTo(view, 'Endast för estim');
    expect(view.getByText('Visas aldrig för kunden')).toBeDefined();
    await goTo(view, 'Vad estim får göra');
    const waSwitch = view.getByRole('switch', { name: 'AI svarar själv på WhatsApp-meddelanden' });
    const mailSwitch = view.getByRole('switch', { name: 'AI svarar själv på mejl' });
    expect(waSwitch.getAttribute('aria-checked')).toBe('false');
    expect(mailSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(waSwitch);
    expect(waSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.saveStep).toHaveBeenCalledWith({
      data: {
        companyId: CID,
        step: 'ai',
        values: {
          send_documents: false,
          whatsapp: { mode: 'always', wait_minutes: null, quiet_from: null, quiet_to: null },
          email: { mode: 'off', wait_minutes: null, quiet_from: null, quiet_to: null },
        },
      },
    }));
  });

  it('stages light prices with the ai step only while the setting is offered (AUTOREPLY_LIGHT_PRICES)', async () => {
    fx.priceOffer = true;
    fx.saveStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    await goTo(view, 'Vad estim får göra');
    expect(view.queryByRole('switch', { name: 'AI får skicka enkla priser själv (WhatsApp)' })).toBeNull();
    fireEvent.click(view.getByRole('switch', { name: 'AI svarar själv på WhatsApp-meddelanden' }));
    const price = await view.findByRole('switch', { name: 'AI får skicka enkla priser själv (WhatsApp)' });
    expect(price.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(price);
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.saveStep).toHaveBeenCalledWith({ data: { companyId: CID, step: 'ai', values: expect.objectContaining({ light_prices: { whatsapp: true, email: false } }) } }));
  });

  it('Priser starts with empty arbetsmoment and offers a button to add standard moments', async () => {
    fx.saveStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    await goTo(view, 'Priser');
    expect(view.getByText('Inga arbetsmoment tillagda.')).toBeDefined();
    expect(view.queryByText('Byte av vägguttag')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Lägg till standardmoment' }));
    expect(view.getByText('Byte av vägguttag')).toBeDefined();
    expect(view.getByRole('button', { name: 'Visa och ändra alla 10' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.saveStep).toHaveBeenCalledWith({
      data: expect.objectContaining({ companyId: CID, step: 'moments', values: expect.arrayContaining([expect.objectContaining({ name: 'Byte av vägguttag' })]) }),
    }));
  });

  it('Dokument marks prepared on Spara och fortsätt and skipped on Hoppa över', async () => {
    fx.markStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    await goTo(view, 'Dokument');
    fireEvent.click(view.getByRole('button', { name: 'Spara och fortsätt' }));
    await waitFor(() => expect(fx.markStep).toHaveBeenCalledWith({ data: { companyId: CID, step: 'documents', status: 'prepared' } }));
    expect(await view.findByRole('heading', { level: 1, name: 'Kanaler' })).toBeDefined();

    fx.markStep.mockClear();
    await goTo(view, 'Dokument');
    fireEvent.click(view.getByRole('button', { name: 'Hoppa över' }));
    await waitFor(() => expect(fx.markStep).toHaveBeenCalledWith({ data: { companyId: CID, step: 'documents', status: 'skipped' } }));

    cleanup();
    fx.get.mockResolvedValue({ ...loaded, steps: { ...loaded.steps, documents: { status: 'skipped' } } });
    const skippedView = wrap(<OnboardingAdminWizard companyId={CID} onClose={vi.fn()} />);
    expect(await skippedView.findByText('Hoppat över')).toBeDefined();
  });

  it('lets admins remove uploaded logo, price files, and documents', async () => {
    const F1 = '00000000-0000-4000-8000-0000000000f1', F2 = '00000000-0000-4000-8000-0000000000f2', F3 = '00000000-0000-4000-8000-0000000000f3';
    fx.get.mockResolvedValue({
      ...loaded,
      files: [
        { id: F1, kind: 'logo', file_name: 'logga.png', doc_type: null, status: 'staged' },
        { id: F2, kind: 'price_file', file_name: 'test.pdf', doc_type: null, status: 'staged' },
        { id: F3, kind: 'document', file_name: 'fskatt.pdf', doc_type: 'fskatt', status: 'staged' },
      ],
    });
    fx.cleanup.mockResolvedValue({ ok: true });
    fx.removeFile.mockResolvedValue({ ok: true });
    const view = wrap(<OnboardingAdminWizard companyId={CID} onClose={vi.fn()} />);
    await goTo(view, 'Företagsuppgifter');
    fireEvent.click(view.getByRole('button', { name: 'Ta bort logga.png' }));
    await waitFor(() => expect(fx.removeFile).toHaveBeenCalledWith({ data: { companyId: CID, fileId: F1 } }));
    await goTo(view, 'Priser');
    fireEvent.click(view.getByRole('button', { name: 'Ta bort test.pdf' }));
    await waitFor(() => expect(fx.removeFile).toHaveBeenCalledWith({ data: { companyId: CID, fileId: F2 } }));
    await goTo(view, 'Dokument');
    fireEvent.click(view.getByRole('button', { name: 'Ta bort fskatt.pdf' }));
    await waitFor(() => expect(fx.removeFile).toHaveBeenCalledWith({ data: { companyId: CID, fileId: F3 } }));
  });

  it('Skicka till kunden sits in the footer with Tillbaka and shows confirmation after sending', async () => {
    fx.send.mockResolvedValue({ ok: true, sent: ['anna@elfirmanorr.se'] });
    const view = openWizard();
    await goTo(view, 'Klart');
    const footer = view.container.querySelector('footer.v2-ob-foot')!;
    const sendBtn = view.getByRole('button', { name: 'Skicka till kunden', exact: true } as never);
    expect(footer.contains(sendBtn)).toBe(true);
    expect(footer.contains(view.getByRole('button', { name: 'Tillbaka' }))).toBe(true);
    fireEvent.click(sendBtn);
    await waitFor(() => expect(fx.send).toHaveBeenCalledWith({ data: { companyId: CID } }));
    expect(await view.findByText(/Skickat till kunden – onboardingen är klar från er sida/)).toBeDefined();
    expect(view.getByText(/anna@elfirmanorr\.se/)).toBeDefined();
    expect(view.getByRole('button', { name: 'Stäng' })).toBeDefined();
    expect(fx.phone).not.toHaveBeenCalled();
  });

  it('Kunden har godkänt i telefon requires a note and calls the phone approval', async () => {
    fx.phone.mockResolvedValue({ ok: true, sent: ['anna@elfirmanorr.se'] });
    const view = openWizard();
    await goTo(view, 'Klart');
    fireEvent.click(view.getByRole('radio', { name: /Kunden har godkänt i telefon/ }));
    const button = view.getByRole('button', { name: 'Skicka inbjudningar' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(view.getByLabelText('Vem godkände och när'), { target: { value: 'Anna, 2 dec kl 10' } });
    fireEvent.click(button);
    await waitFor(() => expect(fx.phone).toHaveBeenCalledWith({ data: { companyId: CID, note: 'Anna, 2 dec kl 10' } }));
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('shows the optional Anbud step and its summary line when ANBUD_ENABLED is on', async () => {
    const view = openWizard();
    expect(await view.findByText('Steg 1 av 9')).toBeDefined();
    expect(view.getByRole('button', { name: /Anbud/ })).toBeDefined();
    await goTo(view, 'Klart');
    expect(view.getByText('Anbud hoppades över')).toBeDefined();
  });

  it('leaves out the Anbud step and its summary line when ANBUD_ENABLED is off', async () => {
    fx.anbud = false;
    const view = openWizard();
    expect(await view.findByText('Steg 1 av 8')).toBeDefined();
    expect(view.queryByRole('button', { name: /Anbud/ })).toBeNull();
    await goTo(view, 'Klart');
    expect(view.getByText('Steg 8 av 8')).toBeDefined();
    expect(view.queryByText(/Anbud/)).toBeNull();
  });
});

describe('unsaved changes', () => {
  it('Hoppa över after a change asks first and saves nothing unless Spara is chosen', async () => {
    fx.saveStep.mockResolvedValue({ ok: true });
    const view = openWizard();
    const owner = await view.findByDisplayValue('anna@elfirmanorr.se');
    fireEvent.change(owner, { target: { value: 'ny@elfirmanorr.se' } });
    fireEvent.click(view.getByRole('button', { name: 'Hoppa över' }));
    expect(await view.findByRole('dialog', { name: 'Du har ändringar som inte är sparade' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Avbryt' }));
    await waitFor(() => expect(view.queryByRole('dialog')).toBeNull());
    expect(view.getByText('Steg 1 av 9')).toBeDefined();
    expect((view.getByLabelText('Ägarens e-post') as HTMLInputElement).value).toBe('ny@elfirmanorr.se');
    fireEvent.click(view.getByRole('button', { name: 'Hoppa över' }));
    fireEvent.click(await view.findByRole('button', { name: 'Släng ändringarna' }));
    expect(await view.findByText('Steg 2 av 9')).toBeDefined();
    expect(fx.saveStep).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Tillbaka' }));
    expect((await view.findByLabelText('Ägarens e-post') as HTMLInputElement).value).toBe('anna@elfirmanorr.se');
    fireEvent.change(view.getByLabelText('Ägarens e-post'), { target: { value: 'ny@elfirmanorr.se' } });
    fireEvent.click(view.getByRole('button', { name: 'Hoppa över' }));
    fireEvent.click(await view.findByRole('button', { name: 'Spara' }));
    await waitFor(() => expect(fx.saveStep).toHaveBeenCalledWith({ data: { companyId: CID, step: 'team', values: [{ email: 'ny@elfirmanorr.se', role: 'ägare' }, { email: 'johan@elfirmanorr.se', role: 'användare' }] } }));
    expect(await view.findByText('Steg 2 av 9')).toBeDefined();
  });

  it('moving on without changes asks nothing', async () => {
    const view = openWizard();
    await view.findByDisplayValue('anna@elfirmanorr.se');
    fireEvent.click(view.getByRole('button', { name: 'Hoppa över' }));
    expect(view.getByText('Steg 2 av 9')).toBeDefined();
    expect(view.queryByRole('dialog')).toBeNull();
  });

  it('closing the tab with unsaved changes uses the browser prompt', async () => {
    const view = openWizard();
    fireEvent.change(await view.findByDisplayValue('anna@elfirmanorr.se'), { target: { value: 'x@y.se' } });
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe('administration page', () => {
  it('non-admins never see the wizard', async () => {
    fx.search = { visa: 'nytt' };
    fx.load.mockRejectedValue(new Error('Du saknar behörighet.'));
    fx.flag.mockResolvedValue({ enabled: true });
    const view = wrap(<ManagementPage />);
    expect(await view.findByRole('heading', { name: 'Du saknar behörighet' })).toBeDefined();
    expect(view.queryByTestId('onboarding-wizard')).toBeNull();
    expect(fx.flag).not.toHaveBeenCalled(); expect(fx.list).not.toHaveBeenCalled(); expect(fx.get).not.toHaveBeenCalled();
  });

  it('admins get the wizard for Nytt företag and Fortsätt onboarding on unapplied companies', async () => {
    fx.load.mockResolvedValue([{ id: CID, name: 'Elfirma Norr AB', active: true, updated_at: '2026-12-01T10:00:00Z', activity: '2026-12-01T10:00:00Z', requests: 0, audit: [], members: [], invitations: [] }]);
    fx.flag.mockResolvedValue({ enabled: true }); fx.list.mockResolvedValue([{ companyId: CID, status: 'draft' }]);
    fx.search = { foretag: CID };
    const view = wrap(<ManagementPage />);
    const link = await view.findByRole('link', { name: 'Fortsätt onboarding' });
    expect(link.getAttribute('href')).toContain('visa=nytt');
    cleanup();
    fx.search = { visa: 'nytt' };
    const wizard = wrap(<ManagementPage />);
    expect(await wizard.findByTestId('onboarding-wizard')).toBeDefined();
  });

  it('keeps the two-field form when the onboarding flag is off', async () => {
    fx.load.mockResolvedValue([]); fx.flag.mockResolvedValue({ enabled: false });
    fx.search = { visa: 'nytt' };
    const view = wrap(<ManagementPage />);
    expect(await view.findByRole('button', { name: /Skapa och bjud in/ })).toBeDefined();
    expect(view.queryByTestId('onboarding-wizard')).toBeNull();
  });
});
