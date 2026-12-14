// PORTAL_CHOICE_VERSION in the browser: the store sends the checked save only with the flag on (the version the edit
// started from and the newest decision known then), a refusal comes back as a result with the edits kept, the box
// above the draft and its two buttons, and the drawer's refusal with reload and retry. Flag off: today's write.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import type { RealMutation } from '@/lib/real.schemas';
import type { PortalDecisionSummary } from '@/lib/portal-choice';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: fx.data, realStore: fx.store, mutate: async () => null }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
vi.mock('@/components/estim/thread-history-hook', () => ({ useThreadHistory: () => {} }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/inkorg' } }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { interpretation: null }, error: null }) }) }) }) },
}));
import { Composer } from '@/components/estim/composer';
import { PortalChoiceBox } from '@/components/estim/portal-choice-box';
import { QuoteDrawer } from '@/components/estim/quote-drawer';

afterEach(() => { cleanup(); fx.data = null; fx.store = null; window.localStorage.clear(); });

const TID = '22222222-2222-4222-8222-222222222222';
const DECIDED = '2026-12-14T10:00:00.123456+00:00';
const DRAFT_TEXT = 'Hej Anna, här kommer offerten.';
const lines = [
  { t: 'Elarbete', typ: 'arbete', q: 4, u: 'h', p: 650, rot: true },
  { t: 'Tillval: dimmer', typ: 'arbete', q: 1, u: 'h', p: 650, rot: true, opt: true },
];
const quoteRow = (version: number, owners: number, addOn: boolean) => ({
  id: `q${version}`, company_id: 'c1', thread_id: TID, nr: '1002', version, owners, add_on: addOn, prisform: 'fast', lines, status: 'utkast', created_at: '2026-12-14T09:00:00Z',
});
const accepted: PortalDecisionSummary = {
  threadId: TID, decidedAt: DECIDED, latest: { nr: '1002', version: 3, decision: 'accepted', decidedAt: DECIDED, choice: { owners: 2, addOn: true } },
};
type SnapOpts = { parts?: string[]; channel?: string; quotes?: unknown[]; portalChoices?: PortalDecisionSummary[] | null };
function snapshot({ parts = ['email'], channel = 'email', quotes = [quoteRow(4, 1, false)], portalChoices = [accepted] }: SnapOpts = {}) {
  return {
    platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 }, profile: null,
    threads: [{ id: TID, company_id: 'c1', customer_id: 'k1', channel, status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: null, last_message_at: '2026-12-14T08:00:00Z', created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '070', address: '', place: '' }],
    messages: [],
    quotes,
    drafts: [{ thread_id: TID, company_id: 'c1', text: DRAFT_TEXT, variant: 'std', channel: channel === 'wa' ? 'wa' : 'email', attachments: [], edited: false, warnings: [], needs_review: false, document_ids: null, created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    moments: [], audit: [], channels: [],
    portalChoices,
    features: parts.length ? { on: [], parts: { PORTAL_CHOICE_VERSION: parts }, testCompany: false, testCompanies: true } : undefined,
  };
}

function setup(opts: SnapOpts = {}, answer: (input: RealMutation) => unknown = () => ({ id: null })) {
  const store = createRealStore();
  const write = vi.fn(async (input: RealMutation) => answer(input));
  const reload = vi.fn(async () => {});
  store.connect(write, reload);
  const ai = { interpret: vi.fn(async () => null as unknown), write: vi.fn(async () => null as unknown) };
  store.connectAi(ai);
  const data = snapshot(opts);
  store.hydrate(data as never);
  fx.store = store;
  fx.data = data;
  return { store, write, reload, ai };
}
const refusedDecided = { id: null, refused: { reason: 'customer_decided', decision: 'accepted', quoteNr: '1002', quoteVersion: 3, choice: { owners: 2, addOn: true } } };
const quoteWrite = (write: ReturnType<typeof vi.fn>, call = 0) => write.mock.calls[call]?.[0] as Extract<RealMutation, { kind: 'quote' }>;

describe('drawer save in the store', () => {
  it('flag off: today\'s write, without a check', async () => {
    for (const opts of [{ parts: [] }, { parts: ['whatsapp'] }, { portalChoices: null }] as SnapOpts[]) {
      const { store, write } = setup(opts);
      store.actions.openDrawer(TID);
      store.actions.upd(0, 'p', '700');
      await expect(store.saveQuote()).resolves.toBeNull();
      const input = quoteWrite(write);
      expect(Object.keys(input).sort()).toEqual(['id', 'kind', 'quote']);
      expect(input.quote.lines[0]).toMatchObject({ p: 700 });
    }
  });

  it('flag on: sends the version the edit started from and the decision known then, even after a newer poll', async () => {
    const { store, write, reload, ai } = setup({ portalChoices: [] }, () => refusedDecided);
    store.actions.openDrawer(TID);
    store.actions.upd(0, 'p', '700');
    // A poll during the edit brings the customer's decision; the edit's base stays what it was.
    store.hydrate(snapshot() as never);
    const refusal = await store.saveQuote();
    expect(refusal).toEqual(refusedDecided.refused);
    expect(quoteWrite(write).check).toEqual({ version: 4, decidedAt: null });
    // Nothing was saved: no reload, no new reply, and the edits stay.
    expect(reload).not.toHaveBeenCalled();
    expect(ai.write).not.toHaveBeenCalled();
    expect(store.getSnapshot().threads[0]?.q?.lines[0]?.p).toBe(700);

    // "Ladda om och spara mina ändringar": reads again, then saves on top of the decision it now knows.
    write.mockImplementation(async () => ({ id: null }));
    await expect(store.retryQuoteSave()).resolves.toBeNull();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(quoteWrite(write, 1).check).toEqual({ version: 4, decidedAt: DECIDED });
    expect(quoteWrite(write, 1).quote.lines[0]).toMatchObject({ p: 700 });
  });
});

describe('"Ta med i offerten" in the store', () => {
  it('saves the latest version with the customer\'s owners and add-on through the checked save, and leaves the draft', async () => {
    const { store, write, ai } = setup();
    await expect(store.applyPortalChoice(TID)).resolves.toBeNull();
    const input = quoteWrite(write);
    expect(input.quote).toMatchObject({ nr: '1002', owners: 2, addOn: true, prisform: 'fast' });
    expect(input.quote.lines).toEqual(lines);
    expect(input.check).toEqual({ version: 4, decidedAt: DECIDED });
    expect(ai.write).not.toHaveBeenCalled();
    expect(ai.interpret).not.toHaveBeenCalled();
    expect(store.getSnapshot().drafts[TID]?.text).toBe(DRAFT_TEXT);
  });

  it('puts the choice into unsaved edits the person is working on', async () => {
    const { store, write } = setup();
    store.actions.openDrawer(TID);
    store.actions.upd(0, 'p', '700');
    await store.applyPortalChoice(TID);
    expect(quoteWrite(write).quote).toMatchObject({ owners: 2, addOn: true });
    expect(quoteWrite(write).quote.lines[0]).toMatchObject({ p: 700 });
  });

  it('leaves the quote as it was when refused', async () => {
    const { store } = setup({}, () => ({ id: null, refused: { reason: 'newer_version', latestVersion: 5 } }));
    await expect(store.applyPortalChoice(TID)).resolves.toEqual({ reason: 'newer_version', latestVersion: 5 });
    expect(store.getSnapshot().threads[0]?.q).toMatchObject({ owners: 1, addOn: false });
  });

  it('does nothing with the flag off or when the box does not apply', async () => {
    for (const opts of [{ parts: [] }, { quotes: [quoteRow(4, 2, true)] }, { quotes: [quoteRow(3, 1, false)] }] as SnapOpts[]) {
      const { store, write } = setup(opts);
      await expect(store.applyPortalChoice(TID)).resolves.toBeNull();
      expect(write).not.toHaveBeenCalled();
    }
  });
});

function Live() {
  const state = useSyncExternalStore(fx.store!.subscribe, fx.store!.getSnapshot);
  const thread = state.threads[0];
  return thread ? <Composer thread={thread} /> : null;
}

describe('the box above the draft', () => {
  it('is not there with the flag off, and the draft is unchanged', () => {
    setup({ parts: [] });
    render(<Live />);
    expect(screen.queryByRole('region', { name: 'Kundens val i portalen' })).toBeNull();
    expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(DRAFT_TEXT);
  });

  it('says what the customer approved and that the newer version is not approved, above the untouched draft', () => {
    setup();
    render(<Live />);
    const box = screen.getByRole('region', { name: 'Kundens val i portalen' });
    expect(box.textContent).toContain('Kunden godkände #1002 v3 med 2 ROT-personer och tillvalet medan du ändrade.');
    expect(box.textContent).toContain('Version 4 med dina ändringar är inte godkänd förrän den har skickats och godkänts igen.');
    expect(screen.queryByRole('button', { name: /Gör tillägg/ })).toBeNull();
    expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(DRAFT_TEXT);
  });

  it('"Ta med i offerten" saves the choice and never changes the draft', async () => {
    const { write } = setup();
    render(<Live />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ta med i offerten' })); });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(quoteWrite(write).quote).toMatchObject({ owners: 2, addOn: true });
    expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(DRAFT_TEXT);
  });

  it('"Behåll mina ändringar" hides the box for this decision only', () => {
    const { write } = setup();
    const view = render(<Live />);
    fireEvent.click(screen.getByRole('button', { name: 'Behåll mina ändringar' }));
    expect(screen.queryByRole('region', { name: 'Kundens val i portalen' })).toBeNull();
    expect(write).not.toHaveBeenCalled();
    view.unmount();
    render(<Live />);
    expect(screen.queryByRole('region', { name: 'Kundens val i portalen' })).toBeNull();
    // A new decision (another time) shows again.
    cleanup();
    fx.data = snapshot({ portalChoices: [{ ...accepted, decidedAt: '2026-12-14T12:00:00Z', latest: { ...accepted.latest!, decidedAt: '2026-12-14T12:00:00Z' } }] });
    render(<PortalChoiceBox thread={fx.store!.getSnapshot().threads[0]!} />);
    expect(screen.getByRole('region', { name: 'Kundens val i portalen' })).toBeTruthy();
  });

  it('shows a refusal with a way to reload and retry', async () => {
    const { write, reload } = setup({}, () => refusedDecided);
    render(<Live />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ta med i offerten' })); });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Kunden har godkänt #1002 v3 med 2 ROT-personer och tillvalet medan du ändrade. Inget sparades.');
    write.mockImplementation(async () => ({ id: null }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ladda om och försök igen' })); });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(reload).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is hidden for a channel the flag does not cover', () => {
    setup({ parts: ['whatsapp'] });
    render(<Live />);
    expect(screen.queryByRole('region', { name: 'Kundens val i portalen' })).toBeNull();
  });
});

describe('the drawer\'s refusal', () => {
  it('shows why nothing was saved and saves the kept edits after reloading', async () => {
    const { store, write, reload } = setup({ portalChoices: [] }, () => refusedDecided);
    store.actions.openDrawer(TID);
    render(<QuoteDrawer />);
    act(() => { store.actions.upd(0, 'p', '700'); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara' })); });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Kunden har godkänt #1002 v3');
    expect(alert.textContent).toContain('Dina ändringar finns kvar.');
    expect(reload).not.toHaveBeenCalled();
    write.mockImplementation(async () => ({ id: null }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ladda om och spara mina ändringar' })); });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(reload).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
