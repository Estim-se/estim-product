import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { WhatsAppOnboardingCard } from '@/components/estim/whatsapp-onboarding-card';
import { KanalerPage } from '@/components/estim/kanaler-page';
import { cardState, maskPhone, normalizePhone, type WhatsAppStatus } from '@/lib/whatsapp-onboarding';

const fx = vi.hoisted(() => ({ request: vi.fn(), cancel: vi.fn(), status: vi.fn(), refresh: vi.fn(), role: 'ägare' }));
vi.mock('@/lib/whatsapp-onboarding.functions', () => ({ requestWhatsApp: fx.request, cancelWhatsAppRequest: fx.cancel, getWhatsAppStatus: fx.status }));
vi.mock('@/lib/channel.functions', () => ({ saveWhatsAppChannel: vi.fn() }));
vi.mock('@/lib/email-client', () => ({ getEmailConnection: vi.fn(async () => null), startEmailConnect: vi.fn(), disconnectEmail: vi.fn() }));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock('@/components/estim/top-header', () => ({ TopHeader: () => null }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', data: { company: { name: 'Bygg AB' }, channels: [], role: fx.role, whatsAppSendingConnected: false }, refresh: fx.refresh,
}) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); fx.role = 'ägare'; });

type On = Extract<WhatsAppStatus, { enabled: true }>;
const req = (status: NonNullable<On['request']>['status'], failureReason: NonNullable<On['request']>['failureReason'] = null): On =>
  ({ enabled: true, connected: false, request: { id: '00000000-0000-4000-8000-000000000001', status, phone: '+46 70*** ** 67', displayName: 'Elfirma Norr', failureReason } });
const card = (status: On, isOwner = true) => render(<WhatsAppOnboardingCard status={status} isOwner={isOwner} onChanged={vi.fn()} />);

describe('WhatsApp onboarding helpers', () => {
  it('masks a Swedish number as +46 70*** ** 67', () => expect(maskPhone('+46701234567')).toBe('+46 70*** ** 67'));
  it('normalises typed numbers to E.164', () => {
    expect(normalizePhone('+46 70 123 45 67')).toBe('+46701234567');
    expect(normalizePhone('070-123 45 67')).toBe('+46701234567');
    expect(normalizePhone('+46 ')).toBeNull();
  });
  it('a WhatsApp channel means connected; cancelled means not connected', () => {
    expect(cardState({ ...req('requested'), connected: true })).toBe('connected');
    expect(cardState(req('in_progress'))).toBe('pending');
    expect(cardState(req('cancelled'))).toBe('not_connected');
  });
});

describe('WhatsApp onboarding card', () => {
  it('not connected: shows requirements and opens the form', () => {
    const view = card({ enabled: true, connected: false, request: null });
    expect(view.getByText('Det här behövs')).toBeDefined();
    expect(view.queryByText(/WhatsApp-ID/)).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Anslut WhatsApp' }));
    expect((view.getByLabelText('Telefonnummer') as HTMLInputElement).value).toBe('+46 ');
    expect(view.getByLabelText('Visningsnamn')).toBeDefined();
  });
  it('owner submits a normalised number and display name', async () => {
    fx.request.mockResolvedValue({ ok: true });
    const view = card({ enabled: true, connected: false, request: null });
    fireEvent.click(view.getByRole('button', { name: 'Anslut WhatsApp' }));
    fireEvent.change(view.getByLabelText('Telefonnummer'), { target: { value: '+46 70 123 45 67' } });
    fireEvent.change(view.getByLabelText('Visningsnamn'), { target: { value: ' Elfirma Norr ' } });
    fireEvent.click(view.getByRole('button', { name: 'Skicka förfrågan' }));
    await waitFor(() => expect(fx.request).toHaveBeenCalledWith({ data: { phone: '+46701234567', displayName: 'Elfirma Norr' } }));
  });
  it('non-owners cannot submit', () => {
    const view = card({ enabled: true, connected: false, request: null }, false);
    fireEvent.click(view.getByRole('button', { name: 'Anslut WhatsApp' }));
    expect(view.getByText('Be företagets ägare ansluta WhatsApp.')).toBeDefined();
    expect(view.queryByRole('button', { name: 'Skicka förfrågan' })).toBeNull();
  });
  it('pending: shows Förbereds and cancels the request', async () => {
    fx.cancel.mockResolvedValue({ ok: true });
    const view = card(req('requested'));
    expect(view.getByText('Förbereds')).toBeDefined();
    expect(view.getByText('+46 70*** ** 67')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Avbryt förfrågan' }));
    await waitFor(() => expect(fx.cancel).toHaveBeenCalledWith({ data: { id: '00000000-0000-4000-8000-000000000001' } }));
  });
  it('connected: shows Ansluten with the masked number', () => {
    const view = card({ ...req('connected'), connected: true });
    expect(view.getByText('Ansluten')).toBeDefined();
    expect(view.getByText('Kunderna skriver som vanligt via WhatsApp, och estim förbereder svaren i Inkorg. Ni behöver inte göra något extra.')).toBeDefined();
  });
  it('failed: shows the reason and Försök igen opens the form', () => {
    const view = card(req('failed', 'number_in_whatsapp_app'));
    expect(view.getByRole('alert').textContent).toBe('Numret används redan i WhatsApp-appen.');
    expect(view.getByRole('link', { name: 'Kontakta oss' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Försök igen' }));
    expect(view.getByLabelText('Telefonnummer')).toBeDefined();
  });
});

describe('Kanaler with the flag off', () => {
  it('keeps the old WhatsApp card', async () => {
    fx.status.mockResolvedValue({ enabled: false });
    const view = render(<KanalerPage />);
    await waitFor(() => expect(fx.status).toHaveBeenCalled());
    expect(view.queryByText('Det här behövs')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Anslut WhatsApp' }));
    expect(view.getByLabelText('WhatsApp-ID')).toBeDefined();
  });
});
