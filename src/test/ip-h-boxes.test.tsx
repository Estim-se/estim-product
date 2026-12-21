// IP-H, the boxes at the draft (workstream H of the inbox plan): IR 1 "Gör ni detta?" and the price in one form
// (JOB_BANK + PRICE_GAP_BOX), IR 9 a stable surface while a box works, kept typed values and amounts as people type
// them, and C1.10 boxes above a person's kept text (PERSON_DRAFT_KEEP). With every flag off the views are today's.
// Synthetic data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import type { DraftHoldRow } from '@/lib/person-draft';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  interpretation: null as unknown,
  rpc: vi.fn(async (_name: string, _args: unknown) => ({ data: null, error: null as unknown })),
  save: vi.fn(async (_input: unknown) => ({ ok: true }) as { ok: boolean; reason?: string }),
  mutate: vi.fn(async (_input: unknown) => null as unknown),
  refresh: vi.fn(async () => undefined as unknown),
  readError: false,
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: fx.data, realStore: fx.store, mutate: (input: unknown) => fx.mutate(input), refresh: () => fx.refresh() }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
vi.mock('@/components/estim/thread-history-hook', () => ({ useThreadHistory: () => {} }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/inkorg' } }),
  Link: ({ to, children, className }: React.PropsWithChildren<{ to: string; className?: string }>) => <a href={to} className={className}>{children}</a>,
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
vi.mock('@tanstack/react-query', async () => ({ useQuery: () => ({ data: [] }), QueryClientContext: (await import('react')).createContext(undefined) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (fx.readError ? { data: null, error: { message: 'boom' } } : { data: { interpretation: fx.interpretation }, error: null }) }) }) }),
    rpc: (name: string, args: unknown) => fx.rpc(name, args),
  },
}));
vi.mock('@/lib/job-bank.functions', () => ({ saveJobBank: (input: unknown) => fx.save(input), listJobBank: async () => ({ ok: true, rows: [] }), deleteJobBank: async () => ({ ok: true }) }));
vi.mock('@/lib/person-draft.functions', () => ({ chooseDraftHold: async () => ({ ok: true }), keepDraftHold: async () => ({ ok: true }) }));
import { Composer } from '@/components/estim/composer';
import { MobileThread } from '@/components/estim/mobile-thread';
import { HemPage } from '@/components/estim/v2/hem-page';
import { JobBankBox } from '@/components/estim/job-bank-box';
import { BOX_RUN_TEXT, amount, moneyAmount } from '@/lib/price-gap';
import { JOB_ASK_MAX, JOB_PRICE_TEXT, jobPriceReady, jobPriceRows, jobPriceSubmit } from '@/lib/job-price';
import { splitByBank } from '../../supabase/functions/_shared/job-bank';
import { draftBoxes, settledHoldKey } from '@/lib/draft-boxes';

afterEach(() => { cleanup(); fx.data = null; fx.store = null; fx.interpretation = null; fx.readError = false; vi.clearAllMocks(); });

const TID = '33333333-3333-4333-8333-333333333333';
const CUSTOMER_AT = '2026-12-14T10:00:00.000Z';
const PERSON = 'Hej Anna! Vi kan komma på torsdag.';

type Opts = { parts?: Record<string, string[]>; priceGap?: string[]; draft?: Record<string, unknown>; holds?: Partial<DraftHoldRow>[]; statusUpdatedAt?: string };
function snapshot({ parts = {}, priceGap = [], draft = {}, holds = [], statusUpdatedAt = CUSTOMER_AT }: Opts = {}) {
  const msg = (id: string, from: string, text: string, at: string) => ({
    id, thread_id: TID, company_id: 'c1', from, channel: 'email', text, sent_at: at, created_at: at, delivery_status: 'sent', attachments: [], attachment_files: null,
  });
  return {
    platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 }, profile: { display_name: 'Kim Test' },
    threads: [{ id: TID, company_id: 'c1', customer_id: 'k1', channel: 'email', status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Laddbox', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: CUSTOMER_AT, last_message_at: CUSTOMER_AT, created_at: '2026-12-14T08:00:00Z', updated_at: statusUpdatedAt }],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '0701234567', address: '', place: '' }],
    messages: [msg('m1', 'kund', 'Hej! Kan ni sätta upp en laddbox?', '2026-12-14T08:00:00.000Z'), msg('m2', 'vv', 'Hej Anna, vi kan komma på torsdag.', '2026-12-14T09:00:00.000Z'), msg('m3', 'kund', 'Torsdag passar inte.', CUSTOMER_AT)],
    quotes: [],
    drafts: [{ thread_id: TID, company_id: 'c1', text: '', variant: 'std', channel: 'email', attachments: [], edited: false, warnings: [], needs_review: false, document_ids: null, created_at: CUSTOMER_AT, updated_at: CUSTOMER_AT, ...draft }],
    moments: [], audit: [], channels: [],
    priceGapChannels: priceGap,
    quoteKeepEditsChannels: priceGap,
    draftHolds: holds.map(h => ({ thread_id: TID, person_text: PERSON, by_person: true, held_at: CUSTOMER_AT, ai_text: null, ai_warnings: [], ai_at: CUSTOMER_AT, ...h })),
    features: { on: [], parts, testCompany: false, testCompanies: true },
  };
}

function setup(opts: Opts = {}) {
  const store = createRealStore();
  const reload = vi.fn(async () => {});
  store.connect(vi.fn(async () => ({ id: null })), reload);
  const ai = { interpret: vi.fn(async (..._a: unknown[]) => null as unknown), write: vi.fn(async (..._a: unknown[]) => null as unknown) };
  store.connectAi(ai);
  store.connectDraftHold(vi.fn(async () => ({ ok: true }) as unknown));
  const data = snapshot(opts);
  store.hydrate(data as never);
  fx.store = store;
  fx.data = data;
  return { store, ai, reload, data };
}
function useThread() { return useSyncExternalStore(fx.store!.subscribe, fx.store!.getSnapshot).threads[0]; }
function ComposerView() { const t = useThread(); return t ? <Composer thread={t} /> : null; }
function MobileView() { const t = useThread(); return t ? <MobileThread thread={t} /> : null; }

describe('IP-H (IR 9): amounts as people type them', () => {
  it('reads the other ways people end and start a sum', () => {
    expect(moneyAmount('13 000,-')).toBe(13000);
    expect(moneyAmount('13 000 kr.')).toBe(13000);
    expect(moneyAmount('13.000.-')).toBe(13000);
    expect(moneyAmount('SEK 13000')).toBe(13000);
    expect(moneyAmount('kr 13 000')).toBe(13000);
    expect(moneyAmount('12,500')).toBe(12500);
    expect(moneyAmount('0.500')).toBe(0.5);
    expect(moneyAmount('0,500')).toBe(0.5);
  });
  it('reads "13 000 kr", "13.000" and "13.000,50" as thirteen thousand', () => {
    expect(moneyAmount('13 000 kr')).toBe(13000);
    expect(moneyAmount('13\u00a0000:-')).toBe(13000);
    expect(moneyAmount('13.000')).toBe(13000);
    expect(moneyAmount('13.000,50')).toBe(13000.5);
    expect(moneyAmount('1.234.567 SEK')).toBe(1234567);
  });
  it('keeps decimals and refuses what is not a positive number', () => {
    expect(moneyAmount('13,5')).toBe(13.5);
    expect(moneyAmount('1.5')).toBe(1.5);
    expect(moneyAmount('-3')).toBe(0);
    expect(moneyAmount('tretton')).toBe(0);
    // Hours keep today's reading.
    expect(amount('1.500')).toBe(1.5);
  });
});

describe('IP-H (IR 1): the rows of the combined form', () => {
  const interp = { items: [
    { moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' },
    { moment_name: 'Grävning', moment_id: null, quantity: 5, unit: 'm' },
    { moment_name: 'Elcentral', moment_id: 'm1', quantity: 1, unit: 'st' },
  ] };
  it('asks about the asked items and prices the bank\'s yes without a price in the same form', () => {
    const rows = jobPriceRows(['Laddbox'], interp);
    expect(rows.map(r => [r.item, r.unit, r.priceOnly, r.choice])).toEqual([['Laddbox', 'st', false, null], ['Grävning', 'm', true, 'ja']]);
  });
  it('is ready when every item is answered and every yes has a price', () => {
    const rows = jobPriceRows(['Laddbox'], interp);
    expect(jobPriceReady(rows)).toBe(false);
    const answered = rows.map(r => (r.item === 'Laddbox' ? { ...r, choice: 'aldrig' as const } : r));
    expect(jobPriceReady(answered)).toBe(false);
    const priced = answered.map(r => (r.priceOnly ? { ...r, hours: '2' } : r));
    expect(jobPriceReady(priced)).toBe(true);
    expect(jobPriceSubmit(priced)).toMatchObject({ bank: [{ name: 'Laddbox', does: false }], declined: ['Laddbox'], priced: [{ item: 'Grävning' }] });
  });
});

describe('IP-H (C1.10): the boxes read a person\'s hold', () => {
  const gapHold = [{ ai_text: null, ai_warnings: ['Pris saknas: Laddbox'] }];
  const personDraft = { text: PERSON, edited: true };
  it('with PERSON_DRAFT_KEEP the price box stands above the kept text', () => {
    const data = snapshot({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: personDraft, holds: gapHold });
    const thread = { id: TID, ch: 'email', msgs: [{ from: 'kund', sentAt: '2026-12-14T08:00:00.000Z' }, { from: 'vv', sentAt: '2026-12-14T09:00:00.000Z' }, { from: 'kund', sentAt: CUSTOMER_AT }] };
    expect(draftBoxes({ data } as never, thread, { text: PERSON, edited: true })).toEqual({ jobAsk: [], gap: ['Laddbox'], choice: [], overPerson: true });
    // The empty draft's own names still come first, as before.
    expect(draftBoxes({ data } as never, thread, { text: '', warn: ['Pris saknas: Golvvärme'] })).toEqual({ jobAsk: [], gap: ['Golvvärme'], choice: [], overPerson: false });
    // Flag off, a stale hold or a company reply since: nothing.
    const off = snapshot({ priceGap: ['email'], draft: personDraft, holds: gapHold });
    expect(draftBoxes({ data: off } as never, thread, { text: PERSON, edited: true }).gap).toEqual([]);
    expect(draftBoxes({ data } as never, { ...thread, msgs: [...thread.msgs, { from: 'vv', sentAt: '2026-12-14T11:00:00.000Z' }] }, { text: PERSON, edited: true }).gap).toEqual([]);
  });

  for (const [name, View] of [['composer', ComposerView], ['phone view', MobileView]] as const) {
    it(`${name}: shows the box above the person's text and keeps the text`, () => {
      setup({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: gapHold });
      render(<View />);
      expect(screen.getByRole('form', { name: 'Pris saknas' })).toBeTruthy();
      expect(screen.getAllByText(PERSON, { exact: false }).length + (screen.queryByDisplayValue(PERSON) ? 1 : 0)).toBeGreaterThan(0);
    });
    it(`${name}: flag off shows only the person's text, as today`, () => {
      setup({ priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: gapHold });
      render(<View />);
      expect(screen.queryByRole('form', { name: 'Pris saknas' })).toBeNull();
    });
  }

  it('Hem: shows the box and the kept text below it', () => {
    setup({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: gapHold });
    render(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    expect(screen.getByRole('form', { name: 'Pris saknas' })).toBeTruthy();
    expect(screen.getAllByText(PERSON).length).toBeGreaterThan(0);
  });

  it('saving without the AI never empties the person\'s text, and keeps its flags', async () => {
    const { store } = setup({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: gapHold });
    await act(async () => { await store.resolvePriceGap(TID, async () => {}, undefined, false); });
    const d = store.getSnapshot().drafts[TID];
    expect(d?.text).toBe(PERSON);
    expect(d?.manual).toBeFalsy();
    expect(d?.own).toBeFalsy();
  });

  it('with "AI skriver svaret" on the request is interpreted but no reply replaces the person\'s text', async () => {
    const { store, ai } = setup({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: gapHold });
    await act(async () => { await store.resolvePriceGap(TID, async () => {}); });
    expect(ai.interpret).toHaveBeenCalledTimes(1);
    expect(ai.write).not.toHaveBeenCalled();
    expect(store.getSnapshot().drafts[TID]?.text).toBe(PERSON);
  });

  it('submitting the box above the person\'s text keeps the text, the box leaves and Skicka works', async () => {
    const { ai } = setup({ parts: { PERSON_DRAFT_KEEP: ['email'], PRICE_BEFORE_NEW_JOB: ['email'] }, priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: gapHold });
    const { container } = render(<ComposerView />);
    // Over a person's text the box says no reply is written; the reply's own controls wait for it first.
    expect(screen.getByText('Din text ändras inte.')).toBeTruthy();
    expect(container.querySelector('.cmp-f')?.hasAttribute('inert')).toBe(true);
    fireEvent.change(screen.getByLabelText(/Material/), { target: { value: '500' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris' })); });
    await waitFor(() => expect(ai.interpret).toHaveBeenCalled());
    expect(ai.write).not.toHaveBeenCalled();
    // The hold's warnings are unchanged, yet the answered box does not come back and the text can be sent.
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Pris saknas' })).toBeNull());
    expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(PERSON);
    expect(container.querySelector('.cmp-f')?.hasAttribute('inert')).toBe(false);
    expect((screen.getByRole('button', { name: 'Skicka' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a price the list now has is not asked for above the person\'s text', () => {
    const data = snapshot({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: gapHold });
    (data as Record<string, unknown>)['moments'] = [{ name: 'Laddbox', active: true }];
    const thread = { id: TID, ch: 'email', msgs: [{ from: 'kund', sentAt: '2026-12-14T08:00:00.000Z' }, { from: 'vv', sentAt: '2026-12-14T09:00:00.000Z' }, { from: 'kund', sentAt: CUSTOMER_AT }] };
    expect(draftBoxes({ data } as never, thread, { text: PERSON, edited: true }).gap).toEqual([]);
  });

  it('the price choice above the person\'s text keeps it too', async () => {
    const { store, ai } = setup({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: { text: PERSON, edited: true }, holds: [{ ai_text: null, ai_warnings: ['Välj pris: Laddbox'] }] });
    let out: string | undefined;
    await act(async () => { out = await store.resolvePriceChoice(TID, [{ name: 'Laddbox', use: 'list' }]); });
    expect(out).toBe('kept');
    expect(ai.write).not.toHaveBeenCalled();
    expect(store.getSnapshot().drafts[TID]?.text).toBe(PERSON);
  });
});

describe('IP-H (IR 9): a box operation keeps the surface', () => {
  it('the thread keeps its status while the box works, also when a poll reads "analys"', async () => {
    const { store, ai, data } = setup({ priceGap: ['email'], draft: { warnings: ['Pris saknas: Laddbox'] } });
    let release!: () => void;
    ai.interpret.mockImplementation(() => new Promise<null>(r => { release = () => r(null); }));
    let done!: Promise<void>;
    act(() => { done = store.resolvePriceGap(TID, async () => {}); });
    await waitFor(() => expect(ai.interpret).toHaveBeenCalled());
    expect(store.getSnapshot().threads[0]?.status).toBe('svar');
    act(() => { store.hydrate({ ...data, threads: [{ ...data.threads[0]!, status: 'analys', updated_at: new Date().toISOString() }] } as never); });
    expect(store.getSnapshot().threads[0]?.status).toBe('svar');
    expect(store.getSnapshot().drafts[TID]?.busy).toBe(true);
    await act(async () => { release(); await done; });
    // Without an operation a fresh "analys" from the server shows as today.
    act(() => { store.hydrate({ ...data, threads: [{ ...data.threads[0]!, status: 'analys', updated_at: new Date().toISOString() }] } as never); });
    expect(store.getSnapshot().threads[0]?.status).toBe('analys');
  });

  it('typed values survive a remount', () => {
    setup({ priceGap: ['email'], draft: { warnings: ['Pris saknas: Laddbox'] } });
    const first = render(<ComposerView />);
    fireEvent.change(screen.getByLabelText(/Material/), { target: { value: '13 000 kr' } });
    first.unmount();
    render(<ComposerView />);
    expect((screen.getByLabelText(/Material/) as HTMLInputElement).value).toBe('13 000 kr');
    expect(screen.getByText(/13\s000/)).toBeTruthy();
  });
});

describe('IP-H (IR 1): "Gör ni detta?" with the price in one form', () => {
  it('without the price box for the channel it is today\'s job bank box', () => {
    setup({ priceGap: [] });
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    expect(screen.getByRole('form', { name: 'Gör ni det här jobbet?' })).toBeTruthy();
  });

  it('Ja opens the price fields; one submit saves the bank answer, then the price, then reruns once', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }, { moment_name: 'Grävning', moment_id: null, quantity: 5, unit: 'm' }] };
    const { ai } = setup({ priceGap: ['email'] });
    const order: string[] = [];
    fx.save.mockImplementation(async () => { order.push('bank'); return { ok: true }; });
    fx.rpc.mockImplementation(async (name: string) => { order.push(name); return { data: null, error: null }; });
    ai.interpret.mockImplementation(async () => { order.push('interpret'); return null; });
    ai.write.mockImplementation(async () => { order.push('write'); return null; });
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    const form = within(screen.getByRole('form', { name: 'Gör ni det här jobbet, och vad kostar det?' }));
    // The bank's yes without a price is priced in the same form.
    await waitFor(() => expect(form.getByText('Grävning')).toBeTruthy());
    const submit = form.getByRole('button', { name: 'Spara och fortsätt' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(form.getByLabelText('Ja, det gör vi'));
    const materials = form.getAllByLabelText(/Material/);
    expect(materials).toHaveLength(2);
    fireEvent.change(materials[0]!, { target: { value: '13 000 kr' } });
    fireEvent.change(form.getByLabelText(/timmar per m/), { target: { value: '1,5' } });
    expect(submit.disabled).toBe(false);
    await act(async () => { fireEvent.click(submit); });
    await waitFor(() => expect(order).toEqual(['bank', 'estim_import_prices', 'interpret', 'write']));
    expect(fx.save).toHaveBeenCalledWith({ data: { answers: [{ name: 'Laddbox', does: true }], source: 'svar' } });
    const payload = (fx.rpc.mock.calls[0]![1] as { payload: { moments: { name: string; material_per_unit_ex_vat: number; hours_per_unit: number }[] } }).payload;
    expect(payload.moments.map(m => [m.name, m.hours_per_unit, m.material_per_unit_ex_vat])).toEqual([['Laddbox', 0, 13000], ['Grävning', 1.5, 0]]);
  });

  it('a no declines the item in this conversation without a price', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }, { moment_name: 'Elcentral', moment_id: 'm1', quantity: 1, unit: 'st' }] };
    const { ai } = setup({ priceGap: ['email'] });
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    await waitFor(() => expect(screen.queryByText('Läser förfrågan…')).toBeNull());
    fireEvent.click(screen.getByLabelText('Inte just nu'));
    expect(screen.queryAllByLabelText(/Material/)).toHaveLength(0);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara och fortsätt' })); });
    await waitFor(() => expect(ai.interpret).toHaveBeenCalledWith(TID, undefined, { items: ['Laddbox'], all: false }));
    expect(fx.rpc).not.toHaveBeenCalled();
  });
});

describe('IP-H (review of #409): the boxes say what happened and never add twice', () => {
  const gapDraft = { warnings: ['Pris saknas: Laddbox'] };

  it('a failed AI run after a saved price says so and keeps the typed values', async () => {
    const { ai } = setup({ priceGap: ['email'], draft: gapDraft });
    ai.interpret.mockRejectedValue(new Error('down'));
    render(<ComposerView />);
    fireEvent.change(screen.getByLabelText(/Material/), { target: { value: '13 000 kr' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    expect((await screen.findByRole('alert')).textContent).toBe(BOX_RUN_TEXT.aiFailed('Priserna'));
    expect((screen.getByLabelText(/Material/) as HTMLInputElement).value).toBe('13 000 kr');
  });

  it('a busy draft is said, not silent', async () => {
    const { store } = setup({ priceGap: ['email'], draft: gapDraft });
    const first = store.resolvePriceGap(TID, () => new Promise<void>(() => {}));
    await expect(store.resolvePriceGap(TID, async () => {})).rejects.toThrow('busy');
    void first;
  });

  it('the combined form waits for the interpretation and falls back to today\'s box when it cannot be read', async () => {
    fx.readError = true;
    setup({ priceGap: ['email'] });
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    expect(await screen.findByRole('form', { name: 'Gör ni det här jobbet?' })).toBeTruthy();
  });

  it('Spara waits until the interpretation is read', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }] };
    setup({ priceGap: ['email'] });
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    expect(screen.getByText('Läser förfrågan…')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Läser förfrågan…')).toBeNull());
  });

  it('typed values in the combined form survive a remount', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }] };
    setup({ priceGap: ['email'] });
    const first = render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    await waitFor(() => expect(screen.queryByText('Läser förfrågan…')).toBeNull());
    fireEvent.click(screen.getByLabelText('Ja, det gör vi'));
    fireEvent.change(screen.getByLabelText(/Material/), { target: { value: '4 500' } });
    first.unmount();
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    await waitFor(() => expect(screen.queryByText('Läser förfrågan…')).toBeNull());
    expect((screen.getByLabelText(/Material/) as HTMLInputElement).value).toBe('4 500');
  });

  it('a failed price save after the bank answer: no rerun, "partly", and a retry never adds a switched-on item again', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }, { moment_name: 'Grävning', moment_id: null, quantity: 5, unit: 'm' }] };
    const { ai, data } = setup({ priceGap: ['email'] });
    (data as Record<string, unknown>)['moments'] = [{ id: 'm9', name: 'Laddbox', unit: 'st', role: 'elektriker', active: false, hours_per_unit: 2, material_per_unit_ex_vat: 3000, rot_eligible: true, updated_at: '2026-12-01T00:00:00Z' }];
    fx.rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    const view = render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    await waitFor(() => expect(screen.queryByText('Läser förfrågan…')).toBeNull());
    fireEvent.click(screen.getByLabelText('Ja, det gör vi'));
    fireEvent.change(screen.getByLabelText(/timmar per m/), { target: { value: '1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara och fortsätt' })); });
    expect((await screen.findByRole('alert')).textContent).toBe(JOB_PRICE_TEXT.partly);
    expect(fx.mutate).toHaveBeenCalledTimes(1);
    expect(ai.interpret).not.toHaveBeenCalled();
    // A poll now shows the switched-on item as active; the retry must not add a second "Laddbox".
    (data as Record<string, unknown>)['moments'] = [{ id: 'm9', name: 'Laddbox', unit: 'st', role: 'elektriker', active: true, hours_per_unit: 2, material_per_unit_ex_vat: 3000, rot_eligible: true }];
    view.rerender(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara och fortsätt' })); });
    await waitFor(() => expect(ai.interpret).toHaveBeenCalledTimes(1));
    const last = fx.rpc.mock.calls.at(-1)![1] as { payload: { moments: { name: string }[] } };
    expect(last.payload.moments.map(m => m.name)).toEqual(['Grävning']);
    expect(fx.mutate).toHaveBeenCalledTimes(1);
  });

  it('items beyond the eight asked are asked about, not called work the company does', () => {
    const asked = Array.from({ length: 8 }, (_, i) => `Arbete ${i + 1}`);
    const interp = { items: [...asked, 'Arbete 9'].map(n => ({ moment_name: n, moment_id: null, quantity: 1, unit: 'st' })) };
    expect(jobPriceRows(asked, interp).at(-1)).toMatchObject({ item: 'Arbete 9', priceOnly: false, choice: null });
  });

  it('a price-only row can be declined where PRICE_GAP_DECLINE covers the channel', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }, { moment_name: 'Grävning', moment_id: null, quantity: 5, unit: 'm' }] };
    const { ai } = setup({ priceGap: ['email'], parts: { PRICE_GAP_DECLINE: ['email'] } });
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    await waitFor(() => expect(screen.queryByText('Läser förfrågan…')).toBeNull());
    fireEvent.click(screen.getByLabelText('Ja, det gör vi'));
    fireEvent.change(screen.getAllByLabelText(/Material/)[0]!, { target: { value: '500' } });
    fireEvent.click(screen.getByLabelText('Vi gör inte detta'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara och fortsätt' })); });
    await waitFor(() => expect(ai.interpret).toHaveBeenCalledWith(TID, undefined, { items: ['Grävning'], all: false }));
    expect(fx.save).toHaveBeenCalledWith({ data: { answers: [{ name: 'Laddbox', does: true }], source: 'svar' } });
  });
});

describe('IP-H (second review of #409)', () => {
  it('write-reply and the form agree on how many items are asked about', () => {
    const many = Array.from({ length: 12 }, (_, i) => `Arbete ${i + 1}`);
    expect(splitByBank(many, []).ask).toHaveLength(JOB_ASK_MAX);
  });

  it('Spara is disabled while the interpretation is read', () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }] };
    setup({ priceGap: ['email'] });
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    expect(screen.getByText('Läser förfrågan…')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Spara och fortsätt' }) as HTMLButtonElement).disabled).toBe(true);
  });

  for (const declineOn of [false, true]) {
    it(`the whole-request confirm promises the short no only with PRICE_GAP_DECLINE (${declineOn ? 'on' : 'off'})`, async () => {
      fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }] };
      setup({ priceGap: ['email'], parts: declineOn ? { PRICE_GAP_DECLINE: ['email'] } : {} });
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
      await waitFor(() => expect(screen.queryByText('Läser förfrågan…')).toBeNull());
      fireEvent.click(screen.getByLabelText('Nej, aldrig'));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara och fortsätt' })); });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(String(confirm.mock.calls[0]![0]).includes('kort och vänligt nej')).toBe(declineOn);
      confirm.mockRestore();
    });
  }

  it('the price box: a lost answer or a retry never adds an item twice, and a changed price is said', async () => {
    const { ai, store } = setup({ priceGap: ['email'], draft: { warnings: ['Pris saknas: Laddbox', 'Pris saknas: Grävning'] } });
    const data = fx.data as Record<string, unknown>;
    data['moments'] = [{ id: 'm9', name: 'Laddbox', unit: 'st', role: 'elektriker', active: false, hours_per_unit: 2, material_per_unit_ex_vat: 3000, rot_eligible: true, updated_at: '2026-12-01T00:00:00Z' }];
    // The import commits, but its answer is lost; the refresh after the failure shows both items as active.
    fx.rpc.mockResolvedValueOnce({ data: null, error: { message: 'lost' } });
    fx.refresh.mockImplementation(async () => {
      data['moments'] = [
        { id: 'm9', name: 'Laddbox', unit: 'st', role: 'elektriker', active: true, hours_per_unit: 2, material_per_unit_ex_vat: 3000, rot_eligible: true },
        { id: 'm10', name: 'Grävning', unit: 'st', role: 'elektriker', active: true, hours_per_unit: 1, material_per_unit_ex_vat: 0, rot_eligible: true },
      ];
      return undefined;
    });
    const toast = vi.spyOn(store.actions, 'toast');
    const view = render(<ComposerView />);
    const material = screen.getAllByLabelText(/Material/);
    fireEvent.change(screen.getAllByLabelText(/timmar per/)[1]!, { target: { value: '1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    expect((await screen.findByRole('alert')).textContent).toMatch(/Allt sparades inte/);
    expect(fx.refresh).toHaveBeenCalled();
    expect(fx.mutate).toHaveBeenCalledTimes(1);
    // The person changes the price of the item that was already saved, then retries.
    fireEvent.change(screen.getAllByLabelText(/timmar per/)[1]!, { target: { value: '3' } });
    view.rerender(<ComposerView />);
    void material;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    await waitFor(() => expect(ai.interpret).toHaveBeenCalledTimes(1));
    expect(fx.rpc).toHaveBeenCalledTimes(1);
    expect(fx.mutate).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(BOX_RUN_TEXT.alreadyListed(['Grävning']));
  });

  it('the job bank box names what it saved when the AI fails', async () => {
    const { ai } = setup({ priceGap: [] });
    ai.interpret.mockRejectedValue(new Error('down'));
    render(<JobBankBox threadId={TID} names={['Laddbox']} busy={false} channel="email" />);
    fireEvent.click(screen.getByLabelText('Ja, det gör vi'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara och fortsätt' })); });
    expect((await screen.findByRole('alert')).textContent).toBe(BOX_RUN_TEXT.aiFailed('Svaret'));
  });
});

describe('IP-H (final review of #409): a hold with a missing price and a price choice', () => {
  const both = [{ ai_text: null, ai_warnings: ['Pris saknas: Laddbox', 'Välj pris: Elcentral'] }];
  const thread = { id: TID, ch: 'email', msgs: [{ from: 'kund', sentAt: '2026-12-14T08:00:00.000Z' }, { from: 'vv', sentAt: '2026-12-14T09:00:00.000Z' }, { from: 'kund', sentAt: CUSTOMER_AT }] };
  const person = { text: PERSON, edited: true };

  it('the price comes first; once it is answered (or listed) the price choice shows', () => {
    const data = snapshot({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: person, holds: both });
    expect(draftBoxes({ data } as never, thread, person)).toEqual({ jobAsk: [], gap: ['Laddbox'], choice: [], overPerson: true });
    // Answered in this visit (the store's record of answered lines).
    const answered = new Map<string, unknown>([[settledHoldKey(TID, CUSTOMER_AT), ['Pris saknas: Laddbox']]]);
    const realStore = { boxValues: { get: <T,>(k: string) => answered.get(k) as T | undefined } };
    expect(draftBoxes({ data, realStore } as never, thread, person)).toEqual({ jobAsk: [], gap: [], choice: ['Elcentral'], overPerson: true });
    // Or the price list now has the item.
    (data as Record<string, unknown>)['moments'] = [{ name: 'Laddbox', active: true }];
    expect(draftBoxes({ data } as never, thread, person).choice).toEqual(['Elcentral']);
  });

  it('a line the hold gains later shows again, though the hold kept its time', () => {
    const data = snapshot({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: person, holds: [{ ai_text: null, ai_warnings: ['Pris saknas: Golvvärme'] }] });
    const answered = new Map<string, unknown>([[settledHoldKey(TID, CUSTOMER_AT), ['Pris saknas: Laddbox']]]);
    const realStore = { boxValues: { get: <T,>(k: string) => answered.get(k) as T | undefined } };
    expect(draftBoxes({ data, realStore } as never, thread, person).gap).toEqual(['Golvvärme']);
  });

  it('in the composer: saving the price above the person\'s text brings the price choice next', async () => {
    setup({ parts: { PERSON_DRAFT_KEEP: ['email'] }, priceGap: ['email'], draft: person, holds: both });
    render(<ComposerView />);
    expect(screen.getByRole('form', { name: 'Pris saknas' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Material/), { target: { value: '500' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris' })); });
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Pris saknas' })).toBeNull());
    expect(screen.getByRole('form', { name: 'Välj pris' })).toBeTruthy();
    expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(PERSON);
  });
});
