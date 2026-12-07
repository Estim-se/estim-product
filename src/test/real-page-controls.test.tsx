import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EmailChannelCard } from '@/components/estim/email-channel-card';
import { RealChannels } from '@/components/estim/real-channels';
import { CompanyForm } from '@/components/estim/company-form';

const fixture = vi.hoisted(() => ({
  readEmail: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), saveWhatsApp: vi.fn(),
  mutate: vi.fn(), refresh: vi.fn(),
  role: 'ägare',
  sendingConnected: true,
  channels: [] as { type: string; phone_number_id: string }[],
}));
vi.mock('@/lib/email-client', () => ({ getEmailConnection: fixture.readEmail, startEmailConnect: fixture.connect, disconnectEmail: fixture.disconnect }));
vi.mock('@/lib/channel.functions', () => ({ saveWhatsAppChannel: fixture.saveWhatsApp }));
// Keep createMiddleware and createServerFn: the form's AI settings import the auto-reply server functions, which build their middleware when loaded.
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/components/estim/top-header', () => ({ TopHeader: () => null }));
vi.mock('@/components/estim/company-logo', () => ({ CompanyLogo: () => null }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  data: { company: { id: 'company-a', name: 'farax', signature: 'farax', reply_to_email: 'office@example.test', hourly_rate_ex_vat: 680, travel_fee: 450, settings: [true, true, false, true, true, true, false] }, profile: { display_name: 'Abdikarim' }, moments: [], channels: fixture.channels, role: fixture.role, whatsAppSendingConnected: fixture.sendingConnected },
  mutate: fixture.mutate, refresh: fixture.refresh,
}) }));
afterEach(() => { cleanup(); vi.resetAllMocks(); fixture.role = 'ägare'; fixture.channels = []; fixture.sendingConnected = true; });
// CompanyForm reads the connected mailbox with useQuery, so it needs a client like the app has.
const renderForm = (props: ComponentProps<typeof CompanyForm>) => render(<QueryClientProvider client={new QueryClient()}><CompanyForm {...props} /></QueryClientProvider>);

describe('real page actions after presentation changes', () => {
  it.each([['Företag', false], ['Priser', false], ['AI', false], ['Dokument', true], ['Team', true], ['Händelser', true]] as const)('shows the save action on %s only when the form owns that section (hidden: %s)', (section, hidden) => {
    const view = renderForm({ activeSection: section });
    const bar = view.getByRole('button', { name: 'Spara inställningar', hidden: true }).parentElement;
    expect(bar?.hidden).toBe(hidden);
  });
  it('submits the same company changes from the save action outside the form', async () => {
    fixture.mutate.mockResolvedValue({}); fixture.refresh.mockResolvedValue(undefined);
    const target = document.createElement('div');
    document.body.append(target);
    try {
      const view = renderForm({ activeSection: 'Priser', saveTarget: target });
      fireEvent.change(view.getByLabelText('Timpris exkl. moms'), { target: { value: '720' } });
      const button = target.querySelector('button');
      if (!button) throw new Error('Expected the external save action');
      fireEvent.click(button);
      await waitFor(() => expect(fixture.refresh).toHaveBeenCalledTimes(1));
      expect(fixture.mutate).toHaveBeenCalledWith({ kind: 'company', company: expect.objectContaining({ hourly_rate_ex_vat: 720 }) });
    } finally { target.remove(); }
  });
  it.each([[false, false], [true, false], [false, true], [true, true]])('toggles the connection form with configuration %s and company ID %s', (configured, hasId) => {
    fixture.sendingConnected = configured;
    fixture.channels = hasId ? [{ type: 'wa', phone_number_id: '1516723658186972' }] : [];
    fixture.readEmail.mockResolvedValue(null);
    const view = render(<RealChannels />);
    const toggle = view.getByRole('button', { name: 'Anslut WhatsApp' });
    expect(view.queryByLabelText('WhatsApp-ID')).toBeNull();
    fireEvent.click(toggle);
    expect(view.getByLabelText('WhatsApp-ID')).toBeDefined();
    fireEvent.click(toggle);
    expect(view.queryByLabelText('WhatsApp-ID')).toBeNull();
    fireEvent.click(toggle);
    fireEvent.click(view.getByRole('button', { name: 'Stäng' }));
    expect(view.queryByLabelText('WhatsApp-ID')).toBeNull();
    expect(fixture.saveWhatsApp).not.toHaveBeenCalled();
  });
  it.each(['användare', 'ägare'])('keeps technical fields collapsed for %s until opened', role => {
    fixture.role = role; fixture.readEmail.mockResolvedValue(null);
    const view = render(<RealChannels />);
    expect(view.queryByLabelText('WhatsApp-ID')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Anslut WhatsApp' }));
    expect(view.getByLabelText('WhatsApp-ID')).toBeDefined();
  });
  it.each([['Google', 'google'], ['Microsoft 365', 'microsoft']])('keeps mailbox connection choice %s', async (label, provider) => {
    fixture.readEmail.mockResolvedValue(null);
    // Stop before navigating away to an external OAuth provider.
    fixture.connect.mockRejectedValue(new Error('Connection stopped for test'));
    const view = render(<EmailChannelCard isOwner />);
    fireEvent.click(await view.findByRole('button', { name: label }));
    await waitFor(() => expect(fixture.connect).toHaveBeenCalledWith(provider));
  });
  it('shows that the person is being sent on while the sign-in link is prepared', async () => {
    fixture.readEmail.mockResolvedValue(null);
    fixture.connect.mockReturnValue(new Promise(() => {}));
    const view = render(<EmailChannelCard isOwner />);
    fireEvent.click(await view.findByRole('button', { name: 'Microsoft 365' }));
    expect(await view.findByRole('button', { name: 'Öppnar Microsoft…' })).toBeDefined();
    expect(view.getByRole('status').textContent).toBe('Du skickas vidare till Microsoft. Det kan ta några sekunder.');
    expect(view.getByRole('button', { name: 'Google' }).hasAttribute('disabled')).toBe(true);
  });
  it('enables the buttons again when the browser restores the page after Back', async () => {
    fixture.readEmail.mockResolvedValue(null);
    fixture.connect.mockReturnValue(new Promise(() => {}));
    const view = render(<EmailChannelCard isOwner />);
    fireEvent.click(await view.findByRole('button', { name: 'Google' }));
    await view.findByRole('button', { name: 'Öppnar Google…' });
    const fresh = new Event('pageshow');
    window.dispatchEvent(fresh);
    expect(view.getByRole('button', { name: 'Öppnar Google…' })).toBeDefined();
    const restored = Object.assign(new Event('pageshow'), { persisted: true });
    window.dispatchEvent(restored);
    await waitFor(() => expect(view.getByRole('button', { name: 'Google' }).hasAttribute('disabled')).toBe(false));
    expect(view.getByRole('button', { name: 'Microsoft 365' }).hasAttribute('disabled')).toBe(false);
    expect(view.queryByRole('status')).toBeNull();
  });
  it('disconnects only after the existing confirmation', async () => {
    fixture.readEmail.mockResolvedValue({ email: 'office@example.test', provider: 'google', status: 'active' });
    fixture.disconnect.mockResolvedValue({ ok: true });
    const view = render(<EmailChannelCard isOwner />);
    fireEvent.click(await view.findByRole('button', { name: /^Koppla från$/ }));
    expect(fixture.disconnect).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: /^Koppla från$/ }));
    await waitFor(() => expect(fixture.disconnect).toHaveBeenCalledTimes(1));
    await view.findByRole('button', { name: 'Google' });
  });
  it('does not expose mailbox connection controls to non-owners', async () => {
    fixture.readEmail.mockResolvedValue(null);
    const view = render(<EmailChannelCard isOwner={false} />);
    await waitFor(() => expect(fixture.readEmail).toHaveBeenCalled());
    expect(view.queryByRole('button')).toBeNull();
  });
  it('cancels disconnect without calling the service', async () => {
    fixture.readEmail.mockResolvedValue({ email: 'office@example.test', provider: 'microsoft', status: 'active' });
    const view = render(<EmailChannelCard isOwner />);
    fireEvent.click(await view.findByRole('button', { name: /^Koppla från$/ }));
    fireEvent.click(view.getByRole('button', { name: 'Avbryt' }));
    expect(fixture.disconnect).not.toHaveBeenCalled();
    expect(view.queryByRole('group')).toBeNull();
  });
  it('retains the mailbox and exposes a failed disconnect for retry', async () => {
    fixture.readEmail.mockResolvedValue({ email: 'office@example.test', provider: 'google', status: 'active' });
    fixture.disconnect.mockRejectedValue(new Error('Frånkopplingen misslyckades.'));
    const view = render(<EmailChannelCard isOwner />);
    fireEvent.click(await view.findByRole('button', { name: /^Koppla från$/ }));
    fireEvent.click(view.getByRole('button', { name: /^Koppla från$/ }));
    await view.findByRole('alert');
    expect(view.queryByRole('button', { name: 'Google' })).toBeNull();
    expect(view.getByRole('button', { name: /^Koppla från$/ }).hasAttribute('disabled')).toBe(false);
  });
  it('saves the entered WhatsApp identifier then refreshes', async () => {
    fixture.readEmail.mockResolvedValue(null); fixture.saveWhatsApp.mockResolvedValue({}); fixture.refresh.mockResolvedValue(undefined);
    const view = render(<RealChannels />);
    fireEvent.click(view.getByRole('button', { name: 'Anslut WhatsApp' }));
    fireEvent.change(view.getByLabelText('WhatsApp-ID'), { target: { value: '1516723658186972' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara' }));
    await waitFor(() => expect(fixture.refresh).toHaveBeenCalledTimes(1));
    expect(fixture.saveWhatsApp).toHaveBeenCalledWith({ data: { phone_number_id: '1516723658186972' } });
  });
  it('retains the form checkbox change and explicit settings save', async () => {
    fixture.mutate.mockResolvedValue({}); fixture.refresh.mockResolvedValue(undefined);
    const view = renderForm({});
    // Only the documents setting (index 3) is read by the server, so it is the only one shown.
    const checkboxes = view.getAllByRole('checkbox').filter(box => box.closest('#settings-panel-AI'));
    expect(checkboxes).toHaveLength(1);
    expect(view.getByText('AI får bifoga dokument ur biblioteket')).toBeDefined();
    expect(view.queryByText('Boka platsbesök i kalendern')).toBeNull();
    const checkbox = checkboxes[0];
    if (!checkbox) throw new Error('Expected a company setting checkbox');
    fireEvent.click(checkbox);
    expect(fixture.mutate).not.toHaveBeenCalled();
    fireEvent.change(view.getByLabelText('Timpris exkl. moms'), { target: { value: '720' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara inställningar' }));
    await waitFor(() => expect(fixture.refresh).toHaveBeenCalledTimes(1));
    expect(fixture.mutate).toHaveBeenCalledWith({ kind: 'profile', display_name: 'Abdikarim' });
    expect(fixture.mutate).toHaveBeenCalledWith({ kind: 'company', company: expect.objectContaining({ name: 'farax', hourly_rate_ex_vat: 720, settings: [true, true, false, false, true, true, false] }) });
  });
  it('shows an info button after each field label in Företagsuppgifter', async () => {
    const view = renderForm({ activeSection: 'Företag' });
    expect(view.queryByText(/Mejl skickas alltid från brevlådan under Kanaler/)).toBeNull();
    for (const [label, buttonName, expected] of [
      ['Företagsnamn', 'Mer om företagsnamn', /Visas på offerter, i anbudsexporter/],
      ['Visningsnamn', 'Mer om visningsnamn', /Ditt eget namn i estim/],
      ['Signatur', 'Mer om signatur', /Avslutar AI:ns första svar/],
      ['E-post på offerter', 'Mer om e-post på offerter', 'Visas på offerter. Lämnas fältet tomt används den kopplade brevlådan. Mejl skickas alltid från brevlådan under Kanaler.'],
    ] as const) {
      const button = view.getByRole('button', { name: buttonName });
      expect(button.previousElementSibling?.textContent).toBe(label);
      fireEvent.click(button);
      expect(await screen.findByText(expected)).toBeDefined();
      fireEvent.click(button);
    }
  });
});