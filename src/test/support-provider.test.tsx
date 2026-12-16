// Admin Support Mode in the customer's own workspace: the provider that feeds the customer's pages
// (src/components/estim/support/support-provider.tsx). Pages under it read the customer's company (never the admin's
// own), price and company saves go to the audited support functions, sending and every other save is refused without
// a request, a refusal from the gate closes the view and drops the data, and leaving records the exit. Synthetic data;
// the gateway is a fake, no network.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  load: vi.fn(), check: vi.fn(), end: vi.fn(), saveCompany: vi.fn(), saveMoment: vi.fn(),
  navigate: vi.fn(async () => {}), pathname: '/',
}));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fx.navigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: fx.pathname } }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock('@/lib/support/support.functions', () => ({
  loadSupportCustomer: fx.load, checkSupportAccess: fx.check, endSupportSession: fx.end,
  supportSaveCompany: fx.saveCompany, supportSaveMoment: fx.saveMoment,
}));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));

import { SupportWorkspaceProvider } from '@/components/estim/support/support-provider';
import { SupportBoundary } from '@/components/estim/support/support-boundary';
import { WorkspaceContext, useWorkspace, type Workspace } from '@/components/estim/workspace-context';
import { EstimProvider, useEstim } from '@/components/estim/store-provider';
import { createRealStore } from '@/lib/real-store';
import { endSupport, startSupport, supportCompany } from '@/lib/support/support-session';
import { supportDenyMessage } from '@/lib/support/support-rules';
import { SUPPORT_NOT_OFFERED_TEXT, SUPPORT_NO_SEND_TEXT } from '@/lib/support/support-store';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const TID = '33333333-3333-4333-8333-333333333333';
const MID = '00000000-0000-4000-8000-0000000000b1';
const moment = { id: MID, company_id: CUSTOMER, name: 'Byta uttag', unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active: true, updated_at: 'u1' };
const customerWorkspace = () => ({
  platform: false, role: 'användare',
  company: { id: CUSTOMER, name: 'Kund AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650, travel_fee: 450, signature: '', reply_to_email: null, settings: [] },
  profile: { display_name: 'Daniel' },
  threads: [{ id: TID, company_id: CUSTOMER, customer_id: 'k1', channel: 'email', status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: null, last_message_at: '2026-12-14T08:00:00Z', created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
  customers: [{ id: 'k1', company_id: CUSTOMER, name: 'Anna Lind', email: 'anna@example.se', phone: '070', address: '', place: '' }],
  messages: [], quotes: [],
  drafts: [{ thread_id: TID, company_id: CUSTOMER, text: 'Hej Anna', variant: 'std', channel: 'email', attachments: [], edited: false, warnings: [], needs_review: false, document_ids: null, created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
  moments: [moment], audit: [], channels: [], portalChoices: null, questionLists: null, lazy: false,
});
const answer = (over: Record<string, unknown> = {}) => ({ workspace: customerWorkspace(), changes: true, channels: true, ...over });

// The admin's OWN workspace above the support provider: its company must never reach a page below.
const ownStore = createRealStore();
const ownRefresh = vi.fn(async () => undefined);
const ownSignOut = vi.fn(async () => {});
const ownMutate = vi.fn(async () => ({}));
const own = (over: Partial<Workspace> = {}): Workspace => ({
  mode: 'real', setMode: () => {}, signedIn: true, loading: false, error: '',
  data: { platform: true, role: 'ägare', company: { id: 'own', name: 'Bygg Demo AB' }, moments: [], threads: [] } as never,
  realStore: ownStore, refresh: ownRefresh, mutate: ownMutate, signOut: ownSignOut, ...over,
});

let last: Workspace | null = null;
function Probe() {
  const workspace = useWorkspace();
  const { state } = useEstim();
  last = workspace;
  return <div>
    <p data-testid="company">{workspace.data?.company?.name ?? 'ingen'}</p>
    <p data-testid="role">{workspace.data?.role ?? ''}</p>
    <p data-testid="platform">{String(workspace.data?.platform ?? '')}</p>
    <p data-testid="threads">{state.threads.map(t => t.name).join(',')}</p>
    <p data-testid="toast">{state.toast}</p>
    <p data-testid="support">{workspace.support ? `${workspace.support.companyId}:${workspace.support.changes}` : 'nej'}</p>
  </div>;
}
function mount(ownValue: Workspace = own(), strict = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = <QueryClientProvider client={client}><WorkspaceContext.Provider value={ownValue}><EstimProvider>
    <SupportWorkspaceProvider companyId={CUSTOMER}><Probe /></SupportWorkspaceProvider>
  </EstimProvider></WorkspaceContext.Provider></QueryClientProvider>;
  return { client, view: render(strict ? <StrictMode>{tree}</StrictMode> : tree) };
}
const text = (id: string) => screen.getByTestId(id).textContent;
const opened = () => waitFor(() => expect(text('company')).toBe('Kund AB'));

beforeEach(() => {
  startSupport(CUSTOMER);
  fx.load.mockResolvedValue(answer());
  fx.check.mockResolvedValue({ ok: true });
  fx.end.mockResolvedValue({ ok: true });
  fx.saveCompany.mockResolvedValue({ ok: true });
  fx.saveMoment.mockResolvedValue({ ok: true, id: MID });
});
afterEach(() => { cleanup(); endSupport(); vi.clearAllMocks(); vi.useRealTimers(); fx.pathname = '/'; last = null; });

describe('support workspace provider', () => {
  it('gives the pages the customer\'s company, never the admin\'s own, as an ordinary member', async () => {
    mount();
    expect(text('company')).toBe('ingen');
    await opened();
    expect(text('role')).toBe('användare');
    expect(text('platform')).toBe('false');
    expect(text('threads')).toBe('Anna Lind');
    expect(text('support')).toBe(`${CUSTOMER}:true`);
    expect(screen.getByRole('status').textContent).toContain('Supportläge');
    expect(screen.getByRole('status').textContent).toContain('Kund AB');
    expect(fx.load).toHaveBeenCalledWith({ data: { companyId: CUSTOMER, refresh: false } });
    expect(screen.queryByText('Bygg Demo AB')).toBeNull();
    expect(ownRefresh).not.toHaveBeenCalled();
    expect(ownMutate).not.toHaveBeenCalled();
  });

  it('opens once under the development double mount', async () => {
    mount(own(), true);
    await opened();
    expect(fx.load).toHaveBeenCalledTimes(1);
  });

  it('sends a new price item and a changed one to the audited support function, with the values seen', async () => {
    mount();
    await opened();
    const { id: _id, company_id: _c, updated_at: _u, ...fields } = moment;
    await act(async () => { await last!.mutate({ kind: 'moment', moment: { ...fields, name: 'Dra kabel' } }); });
    expect(fx.saveMoment).toHaveBeenLastCalledWith({ data: { companyId: CUSTOMER, momentId: null, changes: expect.objectContaining({ name: { to: 'Dra kabel' }, active: { to: true } }) } });
    await act(async () => { await last!.mutate({ kind: 'moment', moment: { ...fields, id: MID, material_per_unit_ex_vat: 150 } }); });
    expect(fx.saveMoment).toHaveBeenLastCalledWith({ data: { companyId: CUSTOMER, momentId: MID, changes: { material_per_unit_ex_vat: { from: 120, to: 150 } } } });
    await act(async () => { await last!.mutate({ kind: 'company', company: { name: 'Kund AB', signature: '', hourly_rate_ex_vat: 700, travel_fee: 450, reply_to_email: '' } }); });
    expect(fx.saveCompany).toHaveBeenCalledWith({ data: { companyId: CUSTOMER, changes: { hourly_rate_ex_vat: { from: 650, to: 700 } } } });
    expect(ownMutate).not.toHaveBeenCalled();
  });

  it('refuses approving, drafts and every other save without any request, and says so', async () => {
    mount();
    await opened();
    for (const input of [{ kind: 'approve', id: TID }, { kind: 'won', id: TID, won: true }, { kind: 'whatsapp-auto', enabled: true }] as const) {
      await expect(act(() => last!.mutate(input))).rejects.toThrow(SUPPORT_NOT_OFFERED_TEXT);
    }
    expect(text('toast')).toBe(SUPPORT_NOT_OFFERED_TEXT);
    expect(fx.saveCompany).not.toHaveBeenCalled();
    expect(fx.saveMoment).not.toHaveBeenCalled();
    expect(ownMutate).not.toHaveBeenCalled();
  });

  it('never sends: the store\'s send ends with a refusal and the draft stays', async () => {
    mount();
    await opened();
    await act(async () => { last!.realStore.actions.send(TID); });
    await waitFor(() => expect(text('toast')).toBe(SUPPORT_NO_SEND_TEXT));
    expect(last!.realStore.getSnapshot().drafts[TID]?.text).toBe('Hej Anna');
  });

  it('shows the gateway\'s own reason when a save is refused, and closes when the support session ended', async () => {
    mount();
    await opened();
    fx.saveMoment.mockRejectedValueOnce(new Error(supportDenyMessage('stale')));
    const { id: _id, company_id: _c, updated_at: _u, ...fields } = moment;
    await expect(act(() => last!.mutate({ kind: 'moment', moment: { ...fields, id: MID, name: 'X' } }))).rejects.toThrow('Kunden har ändrat');
    expect(text('company')).toBe('Kund AB');
    fx.saveMoment.mockRejectedValueOnce(new Error(supportDenyMessage('no_session')));
    await expect(act(() => last!.mutate({ kind: 'moment', moment: { ...fields, id: MID, name: 'Y' } }))).rejects.toThrow();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Kundvyn är stängd'));
    expect(screen.queryByTestId('company')).toBeNull();
  });

  it('closes and drops the data when the gate refuses, and does not fall back to the admin\'s own company', async () => {
    fx.load.mockRejectedValue(new Error(supportDenyMessage('flag_off')));
    mount();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Kundvyn är stängd'));
    expect(screen.queryByTestId('company')).toBeNull();
    expect(screen.queryByText('Bygg Demo AB')).toBeNull();
    expect(supportCompany()).toBe(CUSTOMER);
  });

  it('closes within the check interval when access is lost', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    await opened();
    fx.check.mockRejectedValue(new Error(supportDenyMessage('not_admin')));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Kundvyn är stängd'));
    expect(last).not.toBeNull();
    expect(screen.queryByTestId('company')).toBeNull();
  });

  it('shows only the customer\'s pages: Administration and the rest are not available', async () => {
    fx.pathname = '/admin';
    mount();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('inte tillgänglig i supportläget'));
    expect(screen.queryByTestId('company')).toBeNull();
  });

  it('records the exit, drops everything, leaves support mode and returns to Administration', async () => {
    const { client } = mount();
    await opened();
    client.setQueryData(['email-connection'], { address: 'kund@example.se' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Avsluta supportläge' })); });
    await waitFor(() => expect(supportCompany()).toBeNull());
    expect(fx.end).toHaveBeenCalledWith({ data: { companyId: CUSTOMER } });
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/admin', search: { foretag: CUSTOMER } });
    expect(ownRefresh).toHaveBeenCalled();
  });

  it('ends with the sign-in: a signed-out admin leaves support mode', async () => {
    mount(own({ signedIn: false }));
    await waitFor(() => expect(supportCompany()).toBeNull());
  });
});

describe('support boundary', () => {
  it('renders the pages unchanged outside support mode', () => {
    endSupport();
    render(<WorkspaceContext.Provider value={own()}><SupportBoundary><p>Egen sida</p></SupportBoundary></WorkspaceContext.Provider>);
    expect(screen.getByText('Egen sida')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(fx.load).not.toHaveBeenCalled();
  });
});
