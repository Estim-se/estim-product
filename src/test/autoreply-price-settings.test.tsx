import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { CompanyForm } from '@/components/estim/company-form';

// Inställningar → AI: the light price switch per channel (flag AUTOREPLY_LIGHT_PRICES), saved with the form.
const fixture = vi.hoisted(() => ({
  mutate: vi.fn(), refresh: vi.fn(), readAuto: vi.fn(), saveAuto: vi.fn(), readPrice: vi.fn(), savePrice: vi.fn(), saveKinds: vi.fn(),
  role: 'ägare' as string, whatsappAutoReply: false,
}));
vi.mock('@/lib/email-client', () => ({ getEmailConnection: vi.fn(async () => null), startEmailConnect: vi.fn(), disconnectEmail: vi.fn() }));
vi.mock('@/lib/channel-autoreply.functions', () => ({ getChannelAutoReply: fixture.readAuto, saveChannelAutoReply: fixture.saveAuto }));
vi.mock('@/lib/autoreply-price.functions', () => ({ saveAutoReplyPriceKinds: fixture.saveKinds, getAutoReplyPrice: fixture.readPrice, saveAutoReplyPrice: fixture.savePrice, getAutoReplyPriceAvailable: vi.fn() }));
vi.mock('@/lib/quote-settings.functions', () => ({ getQuoteProfileSettings: vi.fn(async () => ({ enabled: false })), saveQuoteProfileSettings: vi.fn() }));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/components/estim/top-header', () => ({ TopHeader: () => null }));
vi.mock('@/components/estim/company-logo', () => ({ CompanyLogo: () => null }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', role: fixture.role,
  data: { role: fixture.role, company: { id: 'company-a', name: 'farax', signature: 'farax', reply_to_email: 'office@example.test', hourly_rate_ex_vat: 680, travel_fee: 450, settings: [true, true, false, true, true, true, false], whatsapp_auto_reply: fixture.whatsappAutoReply }, profile: { display_name: 'Abdikarim' }, moments: [], channels: [] },
  mutate: fixture.mutate, refresh: fixture.refresh,
}) }));
afterEach(() => { cleanup(); vi.resetAllMocks(); fixture.role = 'ägare'; fixture.whatsappAutoReply = false; });
const renderAi = () => render(<QueryClientProvider client={new QueryClient()}><CompanyForm v2 activeSection="AI" /></QueryClientProvider>);
const mailOn = { enabled: true, channels: ['email'], settings: [{ channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120, quietFrom: null, quietTo: null }] };
const PRICE_MAIL = 'AI får skicka enkla priser själv (Mejl)';
const PRICE_WA = 'AI får skicka enkla priser själv (WhatsApp)';

describe('light prices in Inställningar → AI', () => {
  it('with the flag off nothing is shown and nothing is saved', async () => {
    fixture.readAuto.mockResolvedValue(mailOn);
    fixture.readPrice.mockResolvedValue({ enabled: false });
    fixture.whatsappAutoReply = true;
    const view = renderAi();
    await waitFor(() => expect(fixture.readPrice).toHaveBeenCalled());
    await view.findByRole('switch', { name: 'AI svarar själv på mejl' });
    expect(view.queryByRole('switch', { name: PRICE_MAIL })).toBeNull();
    expect(view.queryByRole('switch', { name: PRICE_WA })).toBeNull();
  });

  it('is shown under a channel that replies automatically, and saved only with the form', async () => {
    fixture.readAuto.mockResolvedValue(mailOn);
    fixture.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: false, email: false } });
    fixture.savePrice.mockResolvedValue({ ok: true, channel: 'email', lightPrices: true });
    fixture.saveAuto.mockResolvedValue({ ok: true });
    fixture.mutate.mockResolvedValue({}); fixture.refresh.mockResolvedValue(undefined);
    const view = renderAi();
    const price = await view.findByRole('switch', { name: PRICE_MAIL });
    expect(price.getAttribute('aria-checked')).toBe('false');
    // The older WhatsApp button is off, so its price switch is not offered.
    expect(view.queryByRole('switch', { name: PRICE_WA })).toBeNull();
    fireEvent.click(price);
    expect(price.getAttribute('aria-checked')).toBe('true');
    expect(fixture.savePrice).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Spara inställningar' }));
    await waitFor(() => expect(fixture.savePrice).toHaveBeenCalledWith({ data: { channel: 'email', lightPrices: true } }));
    expect(fixture.savePrice).toHaveBeenCalledTimes(1);
    expect(fixture.saveAuto).not.toHaveBeenCalled();
  });

  it('is hidden while the channel does not reply automatically', async () => {
    fixture.readAuto.mockResolvedValue({ ...mailOn, settings: [{ ...mailOn.settings[0], mode: 'off' }] });
    fixture.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: false, email: true } });
    const view = renderAi();
    await view.findByRole('switch', { name: 'AI svarar själv på mejl' });
    await waitFor(() => expect(fixture.readPrice).toHaveBeenCalled());
    expect(view.queryByRole('switch', { name: PRICE_MAIL })).toBeNull();
  });

  it('sits under the older WhatsApp button when it is on', async () => {
    fixture.readAuto.mockResolvedValue({ enabled: false });
    fixture.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: true, email: false } });
    fixture.whatsappAutoReply = true;
    const view = renderAi();
    const price = await view.findByRole('switch', { name: PRICE_WA });
    expect(price.getAttribute('aria-checked')).toBe('true');
    expect(view.getByRole('switch', { name: 'AI svarar själv på alla WhatsApp-meddelanden' })).toBeDefined();
  });

  it('only the owner can change it', async () => {
    fixture.role = 'användare';
    fixture.readAuto.mockResolvedValue(mailOn);
    fixture.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: false, email: false } });
    const view = renderAi();
    const price = await view.findByRole('switch', { name: PRICE_MAIL }) as HTMLButtonElement;
    expect(price.disabled).toBe(true);
  });

  // Price kinds (docs/channels/autoreply-price-kinds.sql): the switch is the heading of two choices.
  describe('the two choices under the switch', () => {
    const LIST = 'Priser ur prislistan (Mejl)', ESTIMATE = 'Prisuppskattning med offert (Mejl)';
    const off = { listPrices: false, estimates: false };

    it('are not offered while the SQL is missing', async () => {
      fixture.readAuto.mockResolvedValue(mailOn);
      fixture.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: false, email: true } });
      const view = renderAi();
      await view.findByRole('switch', { name: PRICE_MAIL });
      expect(view.queryByRole('switch', { name: LIST })).toBeNull();
      expect(view.queryByRole('switch', { name: ESTIMATE })).toBeNull();
    });

    it('show only while the switch is on, and are saved with the form', async () => {
      fixture.readAuto.mockResolvedValue(mailOn);
      fixture.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: false, email: false }, kinds: { whatsapp: off, email: off } });
      fixture.savePrice.mockResolvedValue({ ok: true, channel: 'email', lightPrices: true });
      fixture.saveKinds.mockResolvedValue({ ok: true, channel: 'email', kind: { listPrices: true, estimates: false } });
      fixture.mutate.mockResolvedValue({}); fixture.refresh.mockResolvedValue(undefined);
      const view = renderAi();
      const price = await view.findByRole('switch', { name: PRICE_MAIL });
      expect(view.queryByRole('switch', { name: LIST })).toBeNull();
      fireEvent.click(price);
      const list = view.getByRole('switch', { name: LIST });
      expect(view.getByRole('switch', { name: ESTIMATE }).getAttribute('aria-checked')).toBe('false');
      fireEvent.click(list);
      expect(list.getAttribute('aria-checked')).toBe('true');
      expect(fixture.saveKinds).not.toHaveBeenCalled();
      fireEvent.click(view.getByRole('button', { name: 'Spara inställningar' }));
      await waitFor(() => expect(fixture.saveKinds).toHaveBeenCalledWith({ data: { channel: 'email', listPrices: true, estimates: false } }));
      expect(fixture.savePrice).toHaveBeenCalledWith({ data: { channel: 'email', lightPrices: true } });
    });

    it('a member who is not an owner cannot change them', async () => {
      fixture.role = 'anställd';
      fixture.readAuto.mockResolvedValue(mailOn);
      fixture.readPrice.mockResolvedValue({ enabled: true, lightPrices: { whatsapp: false, email: true }, kinds: { whatsapp: off, email: off } });
      const view = renderAi();
      const list = await view.findByRole('switch', { name: LIST });
      expect((list as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(list);
      expect(list.getAttribute('aria-checked')).toBe('false');
      expect(fixture.saveKinds).not.toHaveBeenCalled();
    });
  });
});
