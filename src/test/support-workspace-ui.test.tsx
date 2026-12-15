// Admin Support Mode, phases 1-2: the read-only customer view (src/components/estim/support/support-workspace.tsx).
// It shows the banner with the company name and exit, the company's data read through the support functions only,
// no action that writes or sends, and it drops every support query on a refusal and on exit. Synthetic data.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  load: vi.fn(),
  thread: vi.fn(),
  end: vi.fn(async () => ({ ok: true })),
  check: vi.fn(async () => ({ ok: true })),
  navigate: vi.fn(async () => {}),
  admin: vi.fn(),
  saveCompany: vi.fn(async () => ({ ok: true })),
  saveMoment: vi.fn(async () => ({ ok: true, id: 'm2' })),
  prepare: vi.fn(async () => ({ uploadId: '01937a4e-0000-7000-8000-000000000001', signedUrl: 'https://storage.example.test/upload?token=t', expiresAt: '' })),
  confirm: vi.fn(async () => ({ ok: true, id: 'doc2' })),
  updateDoc: vi.fn(async () => ({ ok: true })),
  diagnostics: vi.fn(),
  threadDiagnostics: vi.fn(),
  // Phase 4: SUPPORT_INTEGRATIONS is off unless a test says otherwise, so the "Kanaler" tab is hidden.
  integrationsOff: async () => { throw new Error('support:integrations_off: av'); },
  integrations: vi.fn(),
  manageWhatsApp: vi.fn(async () => ({ ok: true })),
}));
fx.integrations.mockImplementation(fx.integrationsOff);
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate }));
vi.mock('@/lib/support/support.functions', () => ({
  loadSupportWorkspace: fx.load, loadSupportThread: fx.thread, endSupportSession: fx.end, checkSupportAccess: fx.check,
  loadSupportAdmin: fx.admin, supportSaveCompany: fx.saveCompany, supportSaveMoment: fx.saveMoment, supportPrepareDocument: fx.prepare,
  supportConfirmDocument: fx.confirm, supportUpdateDocument: fx.updateDoc,
  loadSupportDiagnostics: fx.diagnostics, loadSupportThreadDiagnostics: fx.threadDiagnostics,
  loadSupportIntegrations: fx.integrations, supportManageWhatsApp: fx.manageWhatsApp,
}));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => true }));

import { SupportWorkspace } from '@/components/estim/support/support-workspace';
import { supportDenyMessage, type SupportSnapshot } from '@/lib/support/support-rules';
import type { SupportIntegrations } from '@/lib/support/support-integrations-rules';
import type { SupportAdminView } from '@/components/estim/support/use-support-admin';
import type { CompanyDiagnostics, ThreadDiagnostics } from '@/lib/support/support-diagnostics-rules';

const COMPANY = '00000000-0000-4000-8000-0000000000c1';
const THREAD = '00000000-0000-4000-8000-0000000000a1';
const snapshot: SupportSnapshot = {
  company: { id: COMPANY, name: 'Kund AB', active: true, signature: 'Hälsningar', reply_to_email: null, hourly_rate_ex_vat: 650, travel_fee: 450, whatsapp_auto_reply: false, created_at: '2026-12-01T00:00:00Z' },
  threads: [{ id: THREAD, company_id: COMPANY, customer_id: 'cu1', channel: 'email', status: 'svar', job: 'Byta element', place: null, why: null, asks: [], facts: [], read: true, autopilot: false, whatsapp_auto_override: null, pending_sender: null, suggested_merge_thread_id: null, last_message_at: '2026-12-10T10:00:00Z', last_customer_wa_at: null, created_at: '2026-12-10T10:00:00Z', updated_at: '2026-12-10T10:00:00Z' }],
  customers: [{ id: 'cu1', company_id: COMPANY, name: 'Anna Kund', email: 'anna@example.test', phone: null, address: null, place: null, created_at: '2026-12-10T10:00:00Z' }],
  quotes: [{ id: 'q1', company_id: COMPANY, thread_id: THREAD, nr: '1002', version: 2, status: 'utkast', lines: [{ t: 'Arbete', typ: 'arbete', q: 2, u: 'tim', p: 650, rot: true }], owners: 1, add_on: false, prisform: 'fast', created_at: '2026-12-10T11:00:00Z' }],
  drafts: [{ id: 'd1', company_id: COMPANY, thread_id: THREAD, channel: 'email', text: 'Hej Anna, vi kan komma på tisdag.', edited: false, needs_review: true, warnings: ['Kontrollera tiden'], variant: null, updated_at: '2026-12-10T11:00:00Z' }],
  moments: [{ id: 'm1', company_id: COMPANY, name: 'Byta element', unit: 'st', hours_per_unit: 2, material_per_unit_ex_vat: 900, role: null, rot_eligible: true, active: true }],
  documents: [{ id: 'doc1', company_id: COMPANY, name: 'Villkor', file_name: 'villkor.pdf', doc_type: 'villkor', description: null, uploaded_at: '2026-12-01T00:00:00Z' }],
  channels: [{ type: 'whatsapp' }],
  email: [{ company_id: COMPANY, email: 'info@kund.test', provider: 'nylas', status: 'active' }],
  truncated: [],
  readAt: '2026-12-15T09:00:00Z',
};

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); fx.integrations.mockImplementation(fx.integrationsOff); });
// SUPPORT_ADMIN is off unless a test says otherwise: the view stays read-only.
beforeEach(() => { fx.admin.mockRejectedValue(new Error(supportDenyMessage('admin_off'))); });

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  render(<SupportWorkspace companyId={COMPANY} />, { wrapper });
  return client;
}
/** The view has its data: the page heading is the company name. */
const ready = () => screen.findByRole('heading', { level: 1, name: 'Kund AB' });
const supportKeys = (client: QueryClient) => client.getQueryCache().getAll().map(q => q.queryKey[0]).filter(k => String(k).startsWith('support-'));

describe('support workspace', () => {
  // The Preview runs React's development double mount (StrictMode): the view must open there too, with one read.
  it('opens under the development double mount and still drops its data when it is really left', async () => {
    fx.load.mockResolvedValue(snapshot);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<StrictMode><QueryClientProvider client={client}><SupportWorkspace companyId={COMPANY} /></QueryClientProvider></StrictMode>);
    await ready();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fx.load).toHaveBeenCalledTimes(1);
    expect(supportKeys(client)).toContain('support-workspace');
    view.unmount();
    await waitFor(() => expect(supportKeys(client)).toEqual([]));
  });

  it('shows the banner, the company and its conversation, draft and quote, read-only', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.thread.mockResolvedValue({ threadId: THREAD, truncated: false, messages: [{ id: 'msg1', company_id: COMPANY, thread_id: THREAD, from: 'kund', text: 'Hej, kan ni byta ett element?', channel: 'email', email_subject: null, delivery_status: null, sent_at: '2026-12-10T10:00:00Z', created_at: '2026-12-10T10:00:00Z' }] });
    setup();
    await ready();
    expect(screen.getByText(/Endast läsning/)).toHaveTextContent('Kund AB');
    expect(fx.load).toHaveBeenCalledWith({ data: { companyId: COMPANY, refresh: false } });

    fireEvent.click(screen.getByRole('tab', { name: 'Inkorg' }));
    fireEvent.click(screen.getByRole('button', { name: /Anna Kund/ }));
    expect(await screen.findByText('Hej, kan ni byta ett element?')).toBeInTheDocument();
    expect(fx.thread).toHaveBeenCalledWith({ data: { companyId: COMPANY, threadId: THREAD } });
    expect(screen.getByText('Hej Anna, vi kan komma på tisdag.')).toBeInTheDocument();
    expect(screen.getByText(/Offert #1002 · version 2/)).toBeInTheDocument();
    // Nothing that writes, sends or starts the AI is offered.
    for (const name of [/skicka/i, /godkänn/i, /spara/i, /försök igen/i, /radera/i, /ladda upp/i]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('lists documents without opening files and shows channel status without numbers', async () => {
    fx.load.mockResolvedValue(snapshot);
    setup();
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Dokument' }));
    expect(screen.getByText('Villkor')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Företag' }));
    expect(screen.getByText('WhatsApp: ansluten')).toBeInTheDocument();
  });

  it('shows only the refusal and keeps no support data when access is refused', async () => {
    fx.load.mockRejectedValue(new Error(supportDenyMessage('not_admin')));
    const client = setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('Du saknar behörighet.');
    expect(screen.queryByText('Kund AB')).toBeNull();
    await waitFor(() => expect(supportKeys(client)).toEqual([]));
  });

  it('drops the data it had when a later read is refused (admin role or session lost)', async () => {
    fx.load.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error(supportDenyMessage('session')));
    const client = setup();
    await ready();
    expect(screen.getByText(/Endast läsning/)).toHaveTextContent('Kund AB');
    await act(async () => { await client.refetchQueries({ queryKey: ['support-workspace'] }); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Logga in igen.');
    expect(screen.queryByText('Kund AB')).toBeNull();
    expect(fx.load).toHaveBeenLastCalledWith({ data: { companyId: COMPANY, refresh: true } });
    await waitFor(() => expect(supportKeys(client)).toEqual([]));
  });

  it('closes and drops the data when the access check is refused (flag off, admin removed)', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.check.mockRejectedValueOnce(new Error(supportDenyMessage('flag_off')));
    const client = setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('Supportläget är inte påslaget');
    expect(screen.queryByText('Kund AB')).toBeNull();
    expect(fx.check).toHaveBeenCalledWith({ data: { companyId: COMPANY } });
    await waitFor(() => expect(supportKeys(client)).toEqual([]));
  });

  it('closes at once when the cache is cleared (sign-out in this or another tab)', async () => {
    fx.load.mockResolvedValue(snapshot);
    const client = setup();
    await ready();
    const reads = fx.load.mock.calls.length;
    act(() => { client.clear(); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Logga in igen.');
    expect(screen.queryByText('Kund AB')).toBeNull();
    expect(fx.load.mock.calls.length).toBe(reads);
  });

  it('shows no customer for a conversation whose customer belongs to another company', async () => {
    fx.load.mockResolvedValue({ ...snapshot, threads: [{ ...snapshot.threads[0]!, customer_id: 'customer-of-another-company' }] });
    fx.thread.mockResolvedValue({ threadId: THREAD, truncated: false, messages: [] });
    setup();
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Inkorg' }));
    expect(screen.getByRole('button', { name: /Okänd kund/ })).toBeInTheDocument();
  });

  it('exit records the end, clears the support data and returns to the company in Administration', async () => {
    fx.load.mockResolvedValue(snapshot);
    const client = setup();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Avsluta supportläge' }));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalledWith({ to: '/admin', search: { foretag: COMPANY } }));
    expect(fx.end).toHaveBeenCalledWith({ data: { companyId: COMPANY } });
    expect(supportKeys(client)).toEqual([]);
  });

  it('stays read-only while SUPPORT_ADMIN is off for the company', async () => {
    fx.load.mockResolvedValue(snapshot);
    setup();
    await ready();
    await waitFor(() => expect(fx.admin).toHaveBeenCalledWith({ data: { companyId: COMPANY } }));
    expect(screen.getByText(/Endast läsning/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Företag' }));
    expect(screen.queryByRole('button', { name: /Ändra/ })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Dokument' }));
    expect(screen.queryByRole('button', { name: /Lägg till dokument|Ta bort/ })).toBeNull();
  });

  it('edits company details by sending only the changed field with the value seen', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.admin.mockResolvedValue(adminView);
    setup();
    await ready();
    expect(await screen.findByText(/Ändringar du sparar gäller direkt hos kunden/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Företag' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ändra företagsuppgifter' }));
    fireEvent.change(screen.getByLabelText('Timpris exkl. moms'), { target: { value: '700' } });
    fireEvent.click(screen.getByRole('button', { name: 'Spara hos kunden' }));
    await waitFor(() => expect(fx.saveCompany).toHaveBeenCalledWith({ data: { companyId: COMPANY, changes: { hourly_rate_ex_vat: { from: 650, to: 700 } } } }));
    expect(await screen.findByText('Företagsuppgifterna är sparade.')).toBeInTheDocument();
    // Owner-only settings are not offered.
    expect(screen.queryByLabelText(/dokument ur biblioteket|automatiskt/i)).toBeNull();
  });

  it('shows a stale refusal in place and keeps the view open', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.admin.mockResolvedValue(adminView);
    fx.saveMoment.mockRejectedValueOnce(new Error(supportDenyMessage('stale')));
    setup();
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Företag' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ändra Byta element' }));
    fireEvent.click(screen.getByLabelText('Aktiv'));
    fireEvent.click(screen.getByRole('button', { name: 'Spara hos kunden' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Kunden har ändrat det här');
    expect(fx.saveMoment).toHaveBeenCalledWith({ data: { companyId: COMPANY, momentId: 'm1', changes: { active: { from: true, to: false } } } });
    expect(screen.getByText(/Ändringar du sparar/)).toHaveTextContent('Kund AB');
  });

  it('warns before adding a document the AI may attach, and asks before removing one', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.admin.mockResolvedValue(adminView);
    const put = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', put);
    setup();
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Dokument' }));
    expect(await screen.findByText(/kan därför bifogas i framtida svar/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Lägg till dokument' }));
    fireEvent.change(screen.getByLabelText('Namn'), { target: { value: 'Försäkringsbrev' } });
    const file = new File(['%PDF-1.7'], 'brev.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText(/Fil \(PDF/), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Ladda upp hos kunden' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Bekräfta att dokumentet får bifogas');
    expect(fx.prepare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Jag förstår/));
    fireEvent.click(screen.getByRole('button', { name: 'Ladda upp hos kunden' }));
    await waitFor(() => expect(fx.confirm).toHaveBeenCalled());
    expect(fx.prepare).toHaveBeenCalledWith({ data: { companyId: COMPANY, fileName: 'brev.pdf', type: 'application/pdf', size: file.size, docType: 'forsakring' } });
    expect(put).toHaveBeenCalledWith('https://storage.example.test/upload?token=t', expect.objectContaining({ method: 'PUT' }));
    expect(fx.confirm).toHaveBeenCalledWith({ data: { companyId: COMPANY, uploadId: '01937a4e-0000-7000-8000-000000000001', fileName: 'brev.pdf', name: 'Försäkringsbrev', docType: 'forsakring', description: '' } });

    // Deleting stays with the company's owner.
    expect(screen.queryByRole('button', { name: /Ta bort/ })).toBeNull();
  });

  it('closes the view when the editors\' read is refused for access, and drops their data on exit', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.admin.mockResolvedValue(adminView);
    const client = setup();
    await ready();
    await screen.findByText(/Ändringar du sparar/);
    expect(supportKeys(client)).toContain('support-admin');
    fireEvent.click(screen.getByRole('button', { name: 'Avsluta supportläge' }));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalled());
    expect(supportKeys(client)).toEqual([]);
    cleanup();
    fx.admin.mockRejectedValue(new Error(supportDenyMessage('not_admin')));
    setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('Du saknar behörighet.');
  });

  it('shows company diagnostics only when the tab opens, without actions, and drops them on exit', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.diagnostics.mockResolvedValue(companyDiagnostics);
    const client = setup();
    await ready();
    expect(fx.diagnostics).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Diagnostik' }));
    expect(await screen.findByText(/nummer-id …3210/)).toBeInTheDocument();
    expect(fx.diagnostics).toHaveBeenCalledWith({ data: { companyId: COMPANY } });
    expect(screen.getByText(/1 fastnade/)).toBeInTheDocument();
    expect(screen.getByText('[dold] leverans nekad')).toBeInTheDocument();
    expect(screen.getByText(/Tabeller som saknas.*company_autoreply_price/)).toBeInTheDocument();
    for (const name of [/skicka/i, /kör om/i, /försök igen/i, /starta/i, /spara/i, /koppla/i]) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(supportKeys(client)).toContain('support-diagnostics');
    fireEvent.click(screen.getByRole('button', { name: 'Avsluta supportläge' }));
    await waitFor(() => expect(fx.navigate).toHaveBeenCalled());
    expect(supportKeys(client)).toEqual([]);
  });

  it('closes the view when a diagnostics read is refused', async () => {
    fx.load.mockResolvedValueOnce(snapshot).mockRejectedValue(new Error(supportDenyMessage('not_admin')));
    fx.diagnostics.mockRejectedValue(new Error(supportDenyMessage('not_admin')));
    const client = setup();
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Diagnostik' }));
    await waitFor(() => expect(screen.queryByText('Kund AB')).toBeNull());
    expect(await screen.findByRole('alert')).toHaveTextContent('Du saknar behörighet.');
    await waitFor(() => expect(supportKeys(client)).toEqual([]));
  });

  it('explains a conversation\'s draft and automatic reply on request', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.thread.mockResolvedValue({ threadId: THREAD, truncated: false, messages: [] });
    fx.threadDiagnostics.mockResolvedValue(threadDiagnostics);
    setup();
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Inkorg' }));
    fireEvent.click(screen.getByRole('button', { name: /Anna Kund/ }));
    expect(fx.threadDiagnostics).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Visa diagnostik' }));
    expect(await screen.findByText(/inte säker nog/)).toBeInTheDocument();
    expect(fx.threadDiagnostics).toHaveBeenCalledWith({ data: { companyId: COMPANY, threadId: THREAD } });
    expect(screen.getByText('automatiskt')).toBeInTheDocument();
    expect(screen.getByText(/#1002 v2/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

const adminView: SupportAdminView = {
  ready: true,
  readAt: '2026-12-15T09:00:00Z',
  company: { name: 'Kund AB', signature: 'Hälsningar', reply_to_email: null, hourly_rate_ex_vat: 650, travel_fee: 450 },
  moments: [{ id: 'm1', name: 'Byta element', unit: 'st', hours_per_unit: 2, material_per_unit_ex_vat: 900, role: 'elektriker', rot_eligible: true, active: true }],
  documents: [{ id: 'doc1', name: 'Villkor', doc_type: 'ovrigt', description: '', file_name: 'villkor.pdf', uploaded_at: '2026-12-01T00:00:00Z' }],
  documentsAttached: { whatsapp: true, email: true },
  changes: [],
};
const companyDiagnostics: CompanyDiagnostics = {
  readAt: '2026-12-15T12:00:00Z',
  sending: { whatsappSendConfigured: true },
  channels: [{ type: 'whatsapp', number: '…3210', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }],
  email: [{ provider: 'unipile', status: 'active', email: 'info@kund.test', watchAddress: null, lastEventAt: '2026-12-15T11:00:00Z', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }],
  whatsappRequests: [],
  autoReply: { companyWhatsappAutoReply: true, moduleChannels: ['email'], workerLastRunAt: '2026-12-15T11:58:00Z', workerLive: true, channelSettings: [], lightPrices: [] },
  inboxNotifyLastRunAt: null,
  documentSettings: null,
  features: [{ name: 'SUPPORT_MODE', label: 'Supportläge', on: true, parts: [] }],
  aiJobs: [{ id: 'j1', threadId: THREAD, state: 'queued', interpret: true, createdAt: '2026-12-15T11:00:00Z', updatedAt: '2026-12-15T11:00:00Z', stuck: true }],
  aiErrors: [],
  autoreplyJobs: [],
  deliveryErrors: [{ threadId: THREAD, channel: 'email', status: 'failed', error: '[dold] leverans nekad', createdAt: '2026-12-15T10:00:00Z' }],
  missing: ['company_autoreply_price'],
  truncated: [],
};
const threadDiagnostics: ThreadDiagnostics = {
  readAt: '2026-12-15T12:00:00Z',
  thread: { id: THREAD, channel: 'email', status: 'svar', autopilot: false, whatsappAutoOverride: null, moduleOverride: null, suggestedMerge: false, lastMessageAt: '2026-12-15T11:00:00Z' },
  interpretation: { confidence: 'låg' },
  drafts: [{ id: 'd1', channel: 'email', text: 'Hej', edited: false, needsReview: true, warnings: [], attachmentCount: 0, variant: null, updatedAt: '2026-12-15T11:00:00Z', safetyKind: null, safetyRecord: null, blockReason: 'confidence', blockText: 'Spärrad: tolkningen är inte säker nog (inte hög/medel) och svaret är inte verifierat som en ren fråga eller kvittens.', holdReasons: ['Utkastet är markerat för granskning.'] }],
  lightPrices: false,
  personHold: null,
  quoteVersions: [{ id: 'q1', nr: '1002', version: 2, status: 'utkast', lines: [], owners: 1, addOn: false, prisform: 'fast', createdAt: '2026-12-15T10:00:00Z' }],
  sentQuotes: [],
  aiJobs: [],
  autoreplyJobs: [],
  messages: [{ id: 'm2', from: 'ai', channel: 'email', status: 'sent', error: null, approvedByPerson: false, createdAt: '2026-12-15T11:00:00Z', sentAt: '2026-12-15T11:00:00Z' }],
  audit: [],
  notices: [],
  missing: [],
  truncated: [],
};

// Phase 4 (SUPPORT_INTEGRATIONS): the "Kanaler" tab.
const REQ = '00000000-0000-4000-8000-0000000000e1';
const integrations: SupportIntegrations = {
  whatsapp: { actions: true, connected: false, numberTail: null, requests: [{ id: REQ, status: 'requested', phone: '+46701234567', displayName: 'Kund AB', failureReason: null, createdAt: '2026-12-14T09:00:00Z' }] },
  email: [{ email: 'info@kund.test', provider: 'google', status: 'expired', lastEventAt: '2026-12-01T09:00:00Z', watchAddress: null }],
  owners: [{ name: 'Olle Ägare', email: 'olle@kund.test' }],
  invitations: [],
  onboarding: { status: 'in_progress', steps: [{ step: 'company', state: 'confirmed' }], updatedAt: '2026-12-10T09:00:00Z' },
  readAt: '2026-12-15T09:00:00Z',
};

describe('support workspace, Kanaler tab', () => {
  it('stays hidden while SUPPORT_INTEGRATIONS is off and the view stays open', async () => {
    fx.load.mockResolvedValue(snapshot);
    setup();
    await ready();
    await waitFor(() => expect(fx.integrations).toHaveBeenCalledWith({ data: { companyId: COMPANY } }));
    expect(screen.queryByRole('tab', { name: 'Kanaler' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Kund AB' })).toBeInTheDocument();
  });

  it('shows WhatsApp requests, email status with the owner to contact, and onboarding; email has no connect action', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.integrations.mockResolvedValue(integrations);
    setup();
    await ready();
    fireEvent.click(await screen.findByRole('tab', { name: 'Kanaler' }));
    expect(screen.getByText(/Ändringar du sparar gäller direkt hos kunden/)).toBeInTheDocument();
    expect(screen.getByText('+46701234567')).toBeInTheDocument();
    expect(screen.getByText(/Be ägaren logga in igen/)).toBeInTheDocument();
    expect(screen.getByText(/Olle Ägare · olle@kund.test/)).toBeInTheDocument();
    expect(screen.getByText('Företag: Bekräftat')).toBeInTheDocument();
    for (const name of [/anslut e-post/i, /koppla från/i, /logga in/i, /skicka/i]) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('runs a WhatsApp step for this company only and reads again', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.integrations.mockResolvedValue(integrations);
    setup();
    await ready();
    fireEvent.click(await screen.findByRole('tab', { name: 'Kanaler' }));
    fireEvent.click(screen.getByRole('button', { name: 'Markera som pågår' }));
    await waitFor(() => expect(fx.manageWhatsApp).toHaveBeenCalledWith({ data: { companyId: COMPANY, action: { kind: 'in_progress', requestId: REQ } } }));
    await waitFor(() => expect(fx.integrations.mock.calls.length).toBeGreaterThan(1));
  });

  it('connects a number only after the routing confirmation, with the open request', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.integrations.mockResolvedValue(integrations);
    setup();
    await ready();
    fireEvent.click(await screen.findByRole('tab', { name: 'Kanaler' }));
    fireEvent.change(screen.getByLabelText('phone_number_id'), { target: { value: '12a345' } });
    const connect = screen.getByRole('button', { name: 'Anslut nummer' });
    expect(connect).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(connect);
    await waitFor(() => expect(fx.manageWhatsApp).toHaveBeenCalledWith({ data: { companyId: COMPANY, action: { kind: 'connect', phoneNumberId: '12345', requestId: REQ } } }));
  });

  it('shows a refused WhatsApp step inside the tab and keeps the view open', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.integrations.mockResolvedValue(integrations);
    fx.manageWhatsApp.mockRejectedValueOnce(new Error(supportDenyMessage('wa_failed')));
    setup();
    await ready();
    fireEvent.click(await screen.findByRole('tab', { name: 'Kanaler' }));
    fireEvent.click(screen.getByRole('button', { name: 'Markera som pågår' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('WhatsApp-ändringen kunde inte sparas');
    expect(screen.getByRole('heading', { level: 1, name: 'Kund AB' })).toBeInTheDocument();
  });

  it('closes the view when the WhatsApp step is refused by the support gate', async () => {
    fx.load.mockResolvedValue(snapshot);
    fx.integrations.mockResolvedValue(integrations);
    fx.manageWhatsApp.mockRejectedValueOnce(new Error(supportDenyMessage('not_admin')));
    const client = setup();
    await ready();
    fireEvent.click(await screen.findByRole('tab', { name: 'Kanaler' }));
    fireEvent.click(screen.getByRole('button', { name: 'Markera som pågår' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Du saknar behörighet.');
    expect(screen.queryByText('+46701234567')).toBeNull();
    await waitFor(() => expect(supportKeys(client)).toEqual([]));
  });
});
