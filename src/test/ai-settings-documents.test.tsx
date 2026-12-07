import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { CompanyForm } from '@/components/estim/company-form';
import { documentsEnabled, emailDocumentsEnabled } from '../../supabase/functions/_shared/document-policy';

const fixture = vi.hoisted(() => ({ mutate: vi.fn(), refresh: vi.fn(), readAuto: vi.fn(), saveAuto: vi.fn() }));
vi.mock('@/lib/email-client', () => ({ getEmailConnection: vi.fn(async () => null), startEmailConnect: vi.fn(), disconnectEmail: vi.fn() }));
vi.mock('@/lib/channel-autoreply.functions', () => ({ getChannelAutoReply: fixture.readAuto, saveChannelAutoReply: fixture.saveAuto }));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/components/estim/top-header', () => ({ TopHeader: () => null }));
vi.mock('@/components/estim/company-logo', () => ({ CompanyLogo: () => null }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', role: 'ägare',
  data: { role: 'ägare', company: { id: 'company-a', name: 'farax', signature: 'farax', reply_to_email: 'office@example.test', hourly_rate_ex_vat: 680, travel_fee: 450, settings: [true, true, false, true, true, true, false], whatsapp_auto_reply: false }, profile: { display_name: 'Abdikarim' }, moments: [], channels: [] },
  mutate: fixture.mutate, refresh: fixture.refresh,
}) }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const renderAi = () => render(<QueryClientProvider client={new QueryClient()}><CompanyForm v2 activeSection="AI" /></QueryClientProvider>);

describe('document sending per channel', () => {
  it('email follows the WhatsApp choice until chosen, then uses its own', () => {
    expect(emailDocumentsEnabled([true, true, false, true, true, true, false])).toBe(true);
    expect(emailDocumentsEnabled([true, true, false, false, true, true, false])).toBe(false);
    expect(emailDocumentsEnabled([true, true, false, true, true, true, false, false])).toBe(false);
    expect(emailDocumentsEnabled([true, true, false, false, true, true, false, true])).toBe(true);
    expect(documentsEnabled([true, true, false, false, true, true, false, true])).toBe(false);
    expect(emailDocumentsEnabled(null)).toBe(false);
  });
  it('without email auto-reply only WhatsApp has the documents switch', async () => {
    fixture.readAuto.mockResolvedValue({ enabled: false });
    const view = renderAi();
    await waitFor(() => expect(fixture.readAuto).toHaveBeenCalled());
    expect(view.getByLabelText('AI får bifoga dokument ur biblioteket (WhatsApp)')).toBeDefined();
    expect(view.queryByLabelText('AI får bifoga dokument ur biblioteket (Mejl)')).toBeNull();
  });
  it('Mejl gets its own switch, and changing it saves only the email choice', async () => {
    fixture.readAuto.mockResolvedValue({ enabled: true, channels: ['email'], settings: [] });
    fixture.mutate.mockResolvedValue({}); fixture.refresh.mockResolvedValue(undefined);
    const view = renderAi();
    const mail = await view.findByLabelText('AI får bifoga dokument ur biblioteket (Mejl)') as HTMLInputElement;
    const wa = view.getByLabelText('AI får bifoga dokument ur biblioteket (WhatsApp)') as HTMLInputElement;
    expect(mail.checked).toBe(true); expect(wa.checked).toBe(true);
    fireEvent.click(mail);
    expect(mail.checked).toBe(false); expect(wa.checked).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Spara inställningar' }));
    await waitFor(() => expect(fixture.mutate).toHaveBeenCalledWith({ kind: 'company', company: expect.objectContaining({ settings: [true, true, false, true, true, true, false, false] }) }));
  });
});
