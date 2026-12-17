import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Customer onboarding wizard and Hem card (ONBOARDING_V2 + VITE_NEW_UI) with mocked server functions.
const fx = vi.hoisted(() => ({
  get: vi.fn(), save: vi.fn(), dismiss: vi.fn(), resume: vi.fn(), approve: vi.fn(), resendInvites: vi.fn(), flag: vi.fn(),
  prepareUpload: vi.fn(), confirmUpload: vi.fn(), removeFile: vi.fn(),
  waRequest: vi.fn(), waCancel: vi.fn(),
  waStatus: { enabled: true, connected: true, request: null } as { enabled: true; connected: boolean; request: null | { id: string; status: string; phone: string; displayName: string; failureReason: null } } | { enabled: false },
  adminGet: vi.fn(), adminList: vi.fn(), navigate: vi.fn(), role: 'ägare' as string, names: vi.fn(),
  priceOffer: false,
}));
vi.mock('@/lib/autoreply-price.functions', () => ({ saveAutoReplyPriceKinds: vi.fn(), getAutoReplyPriceAvailable: async () => ({ enabled: fx.priceOffer }), getAutoReplyPrice: vi.fn(), saveAutoReplyPrice: vi.fn() }));
vi.mock('@tanstack/react-start', () => {
  const chain = (): Record<string, unknown> => { const c: Record<string, unknown> = {}; for (const k of ['middleware', 'inputValidator', 'server', 'client']) c[k] = () => c; c['handler'] = () => vi.fn(); return c; };
  return { useServerFn: (fn: unknown) => fn, createServerFn: chain, createMiddleware: chain };
});
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fx.navigate,
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => <a href={to} className={className}>{children}</a>,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ uploadToSignedUrl: vi.fn().mockResolvedValue({ error: null }) }) } } }));
vi.mock('@/lib/onboarding.functions', () => ({
  getOnboarding: fx.get, saveOnboardingStep: fx.save, dismissOnboarding: fx.dismiss, resumeOnboarding: fx.resume,
  approveOnboarding: fx.approve, resendOnboardingInvitations: fx.resendInvites, getOnboardingFlag: fx.flag,
  prepareOnboardingUpload: fx.prepareUpload, uploadOnboardingFile: fx.confirmUpload, removeOnboardingFile: fx.removeFile,
  adminGetOnboarding: fx.adminGet, adminListOnboardings: fx.adminList,
}));
vi.mock('@/lib/whatsapp-onboarding.functions', () => ({
  getWhatsAppStatus: async () => fx.waStatus,
  requestWhatsApp: fx.waRequest,
  cancelWhatsAppRequest: fx.waCancel,
}));
vi.mock('@/lib/email-client', () => ({ getEmailConnection: async () => null }));
vi.mock('@/lib/invitee-name.functions', () => ({ getInviteeNamesFlag: fx.names }));
vi.mock('@/components/estim/email-channel-card', () => ({ EmailChannelCard: () => <div>E-postkort</div> }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => true }));
vi.mock('@/lib/tenders.functions', () => ({ listTenders: async () => [] }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: [], drafts: {} }, actions: { send: vi.fn(), select: vi.fn() } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ signedIn: true, mode: 'real', data: { role: fx.role, company: { id: 'c1', name: 'Elfirma Norr AB' }, profile: { display_name: 'Anna Berg' }, messages: [] } }),
}));

import { CustomerOnboardingPage } from '@/components/estim/v2/customer-onboarding';
import { HemPage } from '@/components/estim/v2/hem-page';

const confirmed = { status: 'confirmed' };
const base = {
  status: 'ready_for_customer', dismissed: false, finishMode: 'customer_approves', steps: {}, invitations: { sent: [], failed: [] }, files: [{ id: 'f1', kind: 'price_file', file_name: 'faktura-2026-03.pdf', doc_type: null, status: 'staged' }],
  draft: {
    company: { signature: 'Hälsningar, Elfirma Norr', reply_to_email: 'info@elfirmanorr.se' },
    team: [{ email: 'anna@elfirmanorr.se', role: 'ägare' }],
    prices: { hourly_rate_ex_vat: 680, travel_fee: 450 },
    moments: [{ name: 'Byte av vägguttag', unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120 }],
    ai: { send_documents: true },
  },
};
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
function owner(data: Record<string, unknown> = base) {
  fx.role = 'ägare'; fx.flag.mockResolvedValue({ enabled: true }); fx.get.mockResolvedValue(data);
}
afterEach(() => { cleanup(); vi.resetAllMocks(); fx.waStatus = { enabled: true, connected: true, request: null }; fx.priceOffer = false; });

describe('customer onboarding', () => {
  it.each(['', '0', '400', '30.5'])('blocks invalid quote validity %s and allows correction before saving', async value => {
    owner(); fx.flag.mockResolvedValue({ enabled: true, quoteProfileEnabled: true }); fx.save.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    fireEvent.click(await view.findByRole('button', { name: 'Sätt igång' }));
    const field = await view.findByLabelText('Giltighetstid (dagar)');
    fx.save.mockClear();
    fireEvent.change(field, { target: { value } });
    expect((field as HTMLInputElement).value).toBe(value);
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await view.findByRole('alert');
    expect(fx.save).not.toHaveBeenCalled();
    expect(fx.approve).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '30' } });
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { step: 'company', values: expect.objectContaining({ quote_profile: expect.objectContaining({ validity_days: 30 }) }) } }));
    await view.findByText('Steg 3 av 8');
  });
  it('saves quote details with the company step without applying them immediately', async () => {
    owner(); fx.flag.mockResolvedValue({ enabled: true, quoteProfileEnabled: true }); fx.save.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    fireEvent.click(await view.findByRole('button', { name: 'Sätt igång' }));
    fireEvent.change(await view.findByLabelText('Organisationsnummer'), { target: { value: '556123-4567' } });
    fireEvent.change(view.getByLabelText('Telefon på offerter'), { target: { value: '0701234567' } });
    fireEvent.change(view.getByLabelText('Företagsadress'), { target: { value: 'Testgatan 1' } });
    fireEvent.change(view.getByLabelText('Giltighetstid (dagar)'), { target: { value: '45' } });
    fireEvent.change(view.getByLabelText('Villkorstext på offerter'), { target: { value: 'Betalning 30 dagar' } });
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { step: 'company', values: { signature: 'Hälsningar, Elfirma Norr', reply_to_email: 'info@elfirmanorr.se', quote_profile: { org_nr: '556123-4567', phone: '0701234567', address: 'Testgatan 1', validity_days: 45, terms_text: 'Betalning 30 dagar' } } } }));
    expect(fx.approve).not.toHaveBeenCalled();
  });

  it('is shown only to owners; members never request it', async () => {
    fx.role = 'användare'; fx.flag.mockResolvedValue({ enabled: true }); fx.get.mockResolvedValue(base);
    const view = wrap(<CustomerOnboardingPage />);
    expect(view.getByText('Det finns ingen uppstart att göra.')).toBeDefined();
    const hem = wrap(<HemPage />);
    expect(hem.queryByText('Kom igång med estim')).toBeNull();
    await new Promise(r => setTimeout(r, 0));
    expect(fx.get).not.toHaveBeenCalled(); expect(fx.flag).not.toHaveBeenCalled();
    expect(fx.navigate).not.toHaveBeenCalled();
  });

  it('shows prefilled values and confirms a step with the edited value', async () => {
    owner(); fx.save.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    expect(await view.findByText('Steg 1 av 8')).toBeDefined();
    expect(view.getByRole('heading', { level: 2, name: 'Välkommen Anna!' })).toBeDefined();
    expect(view.getByText('Gå igenom stegen och ändra felaktigheter eller gör tillägg.')).toBeDefined();
    expect(view.queryByText('Det här gör estim åt er')).toBeNull();
    expect(view.queryByText('Ni godkänner allt innan det skickas.')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Sätt igång' }));
    expect(await view.findByText('Hälsningar, Elfirma Norr')).toBeDefined();
    expect(view.getByText('info@elfirmanorr.se')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Ändra e-post på offerter' }));
    fireEvent.change(view.getByLabelText('E-post på offerter'), { target: { value: 'offert@elfirmanorr.se' } });
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { step: 'company', values: { signature: 'Hälsningar, Elfirma Norr', reply_to_email: 'offert@elfirmanorr.se' } } }));
    expect(await view.findByText('Steg 3 av 8')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByText('680 kr')).toBeDefined();
    expect(view.getByText('450 kr')).toBeDefined();
    expect(view.getByText('1 st, till exempel byte av vägguttag')).toBeDefined();
    expect(view.getByText(/faktura-2026-03\.pdf/)).toBeDefined();
  });

  it('with INVITEE_NAMES on, the team step takes a name per person and explains a blank one', async () => {
    owner(); fx.save.mockResolvedValue({ ok: true }); fx.names.mockResolvedValue({ enabled: true });
    const view = wrap(<CustomerOnboardingPage />);
    fireEvent.click(await view.findByRole('button', { name: 'Sätt igång' }));
    fireEvent.click(await view.findByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByText('Steg 3 av 8')).toBeDefined();
    expect(await view.findByText('Lämnas namnet tomt fyller personen i det själv.')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Lägg till person' }));
    fireEvent.change(view.getByLabelText('Namn för ny person (valfritt)'), { target: { value: ' Johan Ek ' } });
    fireEvent.change(view.getByLabelText('E-post för ny person'), { target: { value: 'johan@elfirmanorr.se' } });
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { step: 'team', values: [{ email: 'anna@elfirmanorr.se', role: 'ägare' }, { email: 'johan@elfirmanorr.se', role: 'användare', name: 'Johan Ek' }] } }));
  });

  it('Gör klart senare dismisses and goes to Hem; the Hem card resumes', async () => {
    owner(); fx.dismiss.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    fireEvent.click(await view.findByRole('button', { name: 'Gör klart senare' }));
    await waitFor(() => expect(fx.dismiss).toHaveBeenCalledTimes(1));
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/' });
    cleanup(); fx.navigate.mockReset();

    owner({ ...base, dismissed: true, steps: { company: confirmed, team: confirmed } }); fx.resume.mockResolvedValue({ ok: true });
    const hem = wrap(<HemPage />);
    expect(await hem.findByText('Kom igång med estim')).toBeDefined();
    expect(hem.getByText('3 av 8 klart')).toBeDefined();
    expect(hem.getByText(/Nästa: kontrollera era priser/)).toBeDefined();
    expect(fx.navigate).not.toHaveBeenCalled(); // dismissed: no automatic redirect
    fireEvent.click(hem.getByRole('button', { name: 'Fortsätt' }));
    await waitFor(() => expect(fx.resume).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/kom-igang' }));
  });

  it('an owner who has not dismissed lands in the wizard from Hem', async () => {
    owner();
    wrap(<HemPage />);
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/kom-igang' }));
  });

  it('Godkänn och starta calls approve once, shows who was invited and goes to Hem', async () => {
    owner({ ...base, status: 'in_progress', steps: { company: confirmed, team: confirmed, prices: confirmed, ai: confirmed } });
    let finish: (v: unknown) => void = () => undefined;
    fx.approve.mockImplementation(() => new Promise(r => { finish = r; }));
    const view = wrap(<CustomerOnboardingPage />);
    expect(await view.findByText('Steg 8 av 8')).toBeDefined();
    expect(await view.findByRole('button', { name: 'Anslut: E-post inte ansluten' })).toBeDefined();
    const button = view.getByRole('button', { name: 'Godkänn och starta' });
    fireEvent.click(button); fireEvent.click(button);
    finish({ sent: ['anna@elfirmanorr.se'], failed: [] });
    expect(await view.findByText('Inbjudan skickad')).toBeDefined();
    expect(view.getByText('anna@elfirmanorr.se')).toBeDefined();
    expect(view.queryByRole('button', { name: 'Försök igen' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Till Hem' }));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/' }));
    expect(fx.approve).toHaveBeenCalledTimes(1);
  });

  it('a failed invitation shows Försök igen, which resends and updates the list', async () => {
    owner({ ...base, status: 'in_progress', steps: { company: confirmed, team: confirmed, prices: confirmed, ai: confirmed } });
    fx.approve.mockResolvedValue({ sent: ['anna@elfirmanorr.se'], failed: [{ email: 'per@elfirmanorr.se', error: 'Inbjudan kunde inte mejlas.' }] });
    fx.resendInvites.mockResolvedValue({ sent: ['anna@elfirmanorr.se', 'per@elfirmanorr.se'], failed: [] });
    const view = wrap(<CustomerOnboardingPage />);
    fireEvent.click(await view.findByRole('button', { name: 'Godkänn och starta' }));
    expect(await view.findByText('Inbjudan kunde inte mejlas.')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Försök igen' }));
    await waitFor(() => expect(view.queryByRole('button', { name: 'Försök igen' })).toBeNull());
    expect(fx.resendInvites).toHaveBeenCalledTimes(1);
    expect(view.getByText('per@elfirmanorr.se')).toBeDefined();
  });


  it('applied on the phone shows a short summary with Ser bra ut', async () => {
    owner({ ...base, status: 'applied', finishMode: 'approved_on_phone' }); fx.dismiss.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    expect(await view.findByRole('heading', { name: 'Allt är uppsatt av estim' })).toBeDefined();
    expect(await view.findByText('E-post inte ansluten')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Ser bra ut' }));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/' }));
  });

  it('lets the owner review and adjust AI auto-reply settings before approving', async () => {
    owner({
      ...base,
      steps: { company: confirmed, team: confirmed, prices: confirmed },
      draft: {
        ...base.draft,
        ai: { send_documents: true, whatsapp: { mode: 'deadline', wait_minutes: 60, quiet_from: 1260, quiet_to: 420 }, email: { mode: 'off' } },
      },
    });
    fx.save.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    // Steps without saved keys (Dokument, Kanaler) come before Vad estim får göra.
    expect(await view.findByRole('heading', { level: 1, name: 'Dokument' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Kanaler' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Vad estim får göra' })).toBeDefined();
    expect(view.getByRole('switch', { name: 'AI svarar själv på WhatsApp-meddelanden' }).getAttribute('aria-checked')).toBe('true');
    const mailSwitch = view.getByRole('switch', { name: 'AI svarar själv på mejl' });
    expect(mailSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(mailSwitch);
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({
      data: {
        step: 'ai',
        values: {
          send_documents: true,
          whatsapp: { mode: 'deadline', wait_minutes: 60, quiet_from: 1260, quiet_to: 420 },
          email: { mode: 'always', wait_minutes: null, quiet_from: null, quiet_to: null },
        },
      },
    }));
  });

  it('offers light prices under a channel that replies automatically and stages them with the step (AUTOREPLY_LIGHT_PRICES)', async () => {
    fx.priceOffer = true;
    owner({
      ...base,
      steps: { company: confirmed, team: confirmed, prices: confirmed },
      draft: { ...base.draft, ai: { send_documents: true, whatsapp: { mode: 'always' }, email: { mode: 'off' }, light_prices: { whatsapp: true } } },
    });
    fx.save.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    expect(await view.findByRole('heading', { level: 1, name: 'Dokument' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Kanaler' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Vad estim får göra' })).toBeDefined();
    const waPrice = await view.findByRole('switch', { name: 'AI får skicka enkla priser själv (WhatsApp)' });
    expect(waPrice.getAttribute('aria-checked')).toBe('true');
    expect(view.queryByRole('switch', { name: 'AI får skicka enkla priser själv (Mejl)' })).toBeNull();
    fireEvent.click(view.getByRole('switch', { name: 'AI svarar själv på mejl' }));
    fireEvent.click(await view.findByRole('switch', { name: 'AI får skicka enkla priser själv (Mejl)' }));
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { step: 'ai', values: expect.objectContaining({ light_prices: { whatsapp: true, email: true } }) } }));
  });

  it('shows Inte ifyllt for empty prices, allows adding standard moments, and wraps EmailChannelCard in v2-restyle', async () => {
    owner({
      ...base,
      steps: { company: confirmed, team: confirmed },
      draft: { company: base.draft.company, team: base.draft.team, ai: { send_documents: true } },
    });
    fx.save.mockResolvedValue({ ok: true });
    const view = wrap(<CustomerOnboardingPage />);
    expect(await view.findByRole('heading', { level: 1, name: 'Priser' })).toBeDefined();
    expect(view.getAllByText('Inte ifyllt')).toHaveLength(2);
    expect(view.queryByText('0 kr')).toBeNull();
    expect(view.queryByText(/NaN/)).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Lägg till arbetsmoment' }));
    fireEvent.click(await view.findByRole('button', { name: 'Lägg till standardmoment' }));
    expect(view.getByDisplayValue('Byte av vägguttag')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stäng' }));
    fireEvent.click(view.getByRole('button', { name: 'Ändra timpris exkl. moms' }));
    fireEvent.change(view.getByLabelText('Timpris exkl. moms'), { target: { value: '700' } });
    fireEvent.click(view.getByRole('button', { name: 'Ändra framkörning' }));
    fireEvent.change(view.getByLabelText('Framkörning'), { target: { value: '450' } });
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: { step: 'prices', values: { hourly_rate_ex_vat: 700, travel_fee: 450 } } }));
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith({ data: expect.objectContaining({ step: 'moments' }) }));
    expect(await view.findByRole('heading', { level: 1, name: 'Dokument' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Kanaler' })).toBeDefined();
    expect(view.container.querySelector('.v2-restyle')?.textContent).toContain('E-postkort');
  });

  it('hides WhatsApp auto-reply in Vad estim får göra when WhatsApp is not set up, shows WhatsApp request card in Kanaler, and lets owner remove files', async () => {
    fx.waStatus = { enabled: true, connected: false, request: null };
    fx.removeFile.mockResolvedValue({ ok: true });
    fx.save.mockResolvedValue({ ok: true });
    owner({
      ...base,
      steps: { company: confirmed, team: confirmed },
      files: [
        { id: 'f1', kind: 'price_file', file_name: 'test.pdf', doc_type: null, status: 'staged' },
        { id: 'f2', kind: 'document', file_name: 'fskatt.pdf', doc_type: 'fskatt', status: 'staged' },
      ],
    });
    const view = wrap(<CustomerOnboardingPage />);
    expect(await view.findByRole('heading', { level: 1, name: 'Priser' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Ta bort test.pdf' }));
    await waitFor(() => expect(fx.removeFile).toHaveBeenCalledWith({ data: { fileId: 'f1' } }));
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Dokument' })).toBeDefined();
    expect(view.getByRole('button', { name: 'Ladda upp dokument' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Ta bort fskatt.pdf' }));
    await waitFor(() => expect(fx.removeFile).toHaveBeenCalledWith({ data: { fileId: 'f2' } }));
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Kanaler' })).toBeDefined();
    expect(await view.findByRole('button', { name: 'Anslut WhatsApp' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Stämmer, nästa' }));
    expect(await view.findByRole('heading', { level: 1, name: 'Vad estim får göra' })).toBeDefined();
    expect(view.queryByRole('switch', { name: 'AI svarar själv på WhatsApp-meddelanden' })).toBeNull();
    expect(view.getByRole('switch', { name: 'AI svarar själv på mejl' })).toBeDefined();
  });

  it('never requests admin-only data', async () => {
    owner();
    const view = wrap(<CustomerOnboardingPage />);
    fireEvent.click(await view.findByRole('button', { name: 'Sätt igång' }));
    await view.findByText('Hälsningar, Elfirma Norr');
    wrap(<HemPage />);
    await new Promise(r => setTimeout(r, 0));
    expect(fx.adminGet).not.toHaveBeenCalled(); expect(fx.adminList).not.toHaveBeenCalled();
    expect(JSON.stringify(view.container.innerHTML)).not.toContain('internal');
  });
});
