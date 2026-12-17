import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

const fx = vi.hoisted(() => ({
  role: 'användare', settings: [true, true, false, true, true, true, false, false] as boolean[], autoReply: true,
  mutate: vi.fn(), refresh: vi.fn(), readAuto: vi.fn(), saveAuto: vi.fn(),
  readPrice: vi.fn(), savePrice: vi.fn(), readQuote: vi.fn(), saveQuote: vi.fn(),
}));
vi.mock('@/lib/email-client', () => ({ getEmailConnection: vi.fn(async () => null), startEmailConnect: vi.fn(), disconnectEmail: vi.fn() }));
vi.mock('@/lib/channel-autoreply.functions', () => ({ getChannelAutoReply: fx.readAuto, saveChannelAutoReply: fx.saveAuto }));
vi.mock('@/lib/autoreply-price.functions', () => ({ saveAutoReplyPriceKinds: vi.fn(), getAutoReplyPrice: fx.readPrice, getAutoReplyPriceAvailable: vi.fn(async () => ({ enabled: true })), saveAutoReplyPrice: fx.savePrice }));
vi.mock('@/lib/quote-settings.functions', () => ({ getQuoteProfileSettings: fx.readQuote, saveQuoteProfileSettings: fx.saveQuote }));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/components/estim/company-logo', () => ({ CompanyLogo: () => null }));
const moment = { id: '11111111-1111-4111-8111-111111111111', name: 'Byte till jordat uttag', unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active: true };
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real',
  data: { role: fx.role, company: { id: 'company-a', name: 'Test AB', signature: 'Hej', reply_to_email: '', hourly_rate_ex_vat: 650, travel_fee: 450, settings: fx.settings, whatsapp_auto_reply: fx.autoReply }, profile: { display_name: 'Anna' }, moments: [moment], channels: [] },
  mutate: fx.mutate, refresh: fx.refresh,
}) }));
import { CompanyForm } from '@/components/estim/company-form';
import { CompanyAutoReply } from '@/components/estim/company-auto-reply';

const ASK_OWNER = 'Be ägaren slå på autosvar i inställningarna';
const DOC_WA = 'AI får bifoga dokument ur biblioteket (WhatsApp)', DOC_MAIL = 'AI får bifoga dokument ur biblioteket (Mejl)';
beforeEach(() => {
  fx.role = 'användare'; fx.settings = [true, true, false, true, true, true, false, false]; fx.autoReply = true;
  fx.mutate.mockResolvedValue({}); fx.refresh.mockResolvedValue(undefined);
  fx.readAuto.mockResolvedValue({ enabled: true, channels: ['whatsapp', 'email'], settings: [
    { channel: 'whatsapp', mode: 'always', leadMinutes: null, waitMinutes: 120, quietFrom: null, quietTo: null },
    { channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120, quietFrom: null, quietTo: null }] });
  fx.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: false, email: false } });
  fx.readQuote.mockResolvedValue({ enabled: true, profile: { org_nr: null, phone: null, address: null, validity_days: 30, terms_text: null } });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const mount = () => render(<QueryClientProvider client={new QueryClient()}><CompanyForm v2 /></QueryClientProvider>);
const saveForm = (view: ReturnType<typeof mount>) => fireEvent.click(view.getByRole('button', { name: 'Spara inställningar' }));

describe('settings as an employee', () => {
  it('the document switches are locked and show the stored values', async () => {
    const view = mount();
    const mail = await view.findByLabelText(DOC_MAIL) as HTMLInputElement, wa = view.getByLabelText(DOC_WA) as HTMLInputElement;
    expect(wa.disabled).toBe(true); expect(mail.disabled).toBe(true);
    expect(wa.checked).toBe(true); expect(mail.checked).toBe(false);
    expect(view.getAllByText('Bara ägaren kan ändra AI-inställningarna.').length).toBeGreaterThan(0);
    // The save bar does not appear: nothing was changed.
    expect(view.container.querySelector<HTMLElement>('.settings-save')?.hidden).toBe(true);
  });
  it('follows an owner change that arrives while the form is open (stale form)', async () => {
    const view = mount();
    const mail = await view.findByLabelText(DOC_MAIL) as HTMLInputElement;
    expect(mail.checked).toBe(false);
    fx.settings = [true, true, false, false, true, true, false, true];
    view.rerender(<QueryClientProvider client={new QueryClient()}><CompanyForm v2 /></QueryClientProvider>);
    expect((view.getByLabelText(DOC_MAIL) as HTMLInputElement).checked).toBe(true);
    expect((view.getByLabelText(DOC_WA) as HTMLInputElement).checked).toBe(false);
  });
  it('saves company details, prices and the price catalog, and makes no owner-only write', async () => {
    const view = mount();
    await view.findByLabelText(DOC_MAIL);
    fireEvent.change(view.getByLabelText('Företagsnamn'), { target: { value: 'Nytt namn AB' } });
    fireEvent.change(view.getByLabelText('Timpris exkl. moms'), { target: { value: '720' } });
    fireEvent.change(view.getByLabelText('Framkörning'), { target: { value: '500' } });
    fireEvent.change(view.getAllByLabelText('Timmar per enhet')[0]!, { target: { value: '0.75' } });
    saveForm(view);
    await waitFor(() => expect(fx.refresh).toHaveBeenCalled());
    expect(fx.mutate).toHaveBeenCalledWith({ kind: 'company', company: expect.objectContaining({ name: 'Nytt namn AB', hourly_rate_ex_vat: 720, travel_fee: 500 }) });
    expect(fx.mutate).toHaveBeenCalledWith({ kind: 'moment', moment: expect.objectContaining({ id: '11111111-1111-4111-8111-111111111111', hours_per_unit: 0.75 }) });
    expect(fx.mutate).toHaveBeenCalledWith({ kind: 'profile', display_name: 'Anna' });
    expect(fx.mutate.mock.calls.some(([input]) => (input as { kind: string }).kind === 'whatsapp-auto')).toBe(false);
    expect(fx.saveAuto).not.toHaveBeenCalled();
    expect(fx.savePrice).not.toHaveBeenCalled();
    expect(fx.saveQuote).not.toHaveBeenCalled();
    expect(await view.findByText('Uppgifterna är sparade.')).toBeDefined();
  });
  it('cannot change automatic replies, light prices or the quote details in the form', async () => {
    const view = mount();
    await view.findByLabelText(DOC_MAIL);
    for (const box of view.container.querySelectorAll<HTMLInputElement>('#settings-panel-AI input, #settings-panel-AI button[role="switch"]'))
      if (!box.disabled) fireEvent.click(box);
    for (const input of ['Organisationsnummer', 'Telefon på offerter', 'Företagsadress'])
      expect((view.getByLabelText(input) as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(view.getByLabelText('Signatur'), { target: { value: 'Ny signatur' } });
    saveForm(view);
    await waitFor(() => expect(fx.refresh).toHaveBeenCalled());
    expect(fx.saveAuto).not.toHaveBeenCalled();
    expect(fx.savePrice).not.toHaveBeenCalled();
    expect(fx.saveQuote).not.toHaveBeenCalled();
  });
  it('a refused save shows the ask-an-owner text and no success message', async () => {
    fx.mutate.mockImplementation(async (input: { kind: string }) => { if (input.kind === 'company') throw new Error(ASK_OWNER); return {}; });
    const view = mount();
    await view.findByLabelText(DOC_MAIL);
    fireEvent.change(view.getByLabelText('Företagsnamn'), { target: { value: 'Nytt namn AB' } });
    saveForm(view);
    expect(await view.findByText(ASK_OWNER)).toBeDefined();
    expect(fx.refresh).not.toHaveBeenCalled();
    expect(view.queryByText('Uppgifterna är sparade.')).toBeNull();
  });
});

describe('settings as an owner', () => {
  it('changes a document switch and saves it with the form', async () => {
    fx.role = 'ägare';
    const view = mount();
    const mail = await view.findByLabelText(DOC_MAIL) as HTMLInputElement;
    expect(mail.disabled).toBe(false);
    fireEvent.click(mail);
    expect(mail.checked).toBe(true);
    saveForm(view);
    await waitFor(() => expect(fx.mutate).toHaveBeenCalledWith({ kind: 'company', company: expect.objectContaining({ settings: [true, true, false, true, true, true, false, true] }) }));
    expect(view.queryByText('Bara ägaren kan ändra AI-inställningarna.')).toBeNull();
  });
});

describe('the older WhatsApp automatic reply switch', () => {
  it('is locked for an employee, shows the stored value and never writes', () => {
    const view = render(<CompanyAutoReply />);
    const toggle = view.getByRole('switch') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(fx.mutate).not.toHaveBeenCalled();
    expect(view.getByText(ASK_OWNER)).toBeDefined();
  });
  it('an owner switches it, and a refusal rolls the switch back with the ask-an-owner text', async () => {
    fx.role = 'ägare';
    fx.mutate.mockRejectedValueOnce(new Error(ASK_OWNER));
    const view = render(<CompanyAutoReply />);
    const toggle = view.getByRole('switch') as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    fireEvent.click(toggle);
    expect(fx.mutate).toHaveBeenCalledExactlyOnceWith({ kind: 'whatsapp-auto', enabled: false });
    expect(await view.findByRole('alert')).toBeDefined();
    expect(view.getByRole('alert').textContent).toBe(ASK_OWNER);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(fx.refresh).not.toHaveBeenCalled();
  });
});
