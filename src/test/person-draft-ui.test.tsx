// PERSON_DRAFT_KEEP in the browser (flag with parts email and whatsapp, off by default; docs/feature-flags.md): the box
// above the draft (src/components/estim/person-draft-box.tsx) and its three buttons in the composer, the mobile thread
// and Hem; that nothing about a customer's thanks (THANKS_NO_REPLY) is ever shown; that the store's "Försök igen"
// holds a person's text first (estim_draft_hold_keep) and rewrites nothing when that is refused; and that both server
// functions refuse while the flag is off. Synthetic data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import { HOLD_REFUSED, holdBeforeRewrite, holdPart, type DraftHoldRow } from '@/lib/person-draft';
import { chooseDraftHoldFor, keepDraftHoldFor, readDraftHolds } from '@/lib/person-draft.server';
import { FEATURE_OFF_MESSAGE } from '@/lib/test-company-rules';

type ChooseInput = { data: { threadId: string; channel: string; keep: string } };
const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  choose: null as null | ((input: { data: { threadId: string; channel: string; keep: string } }) => Promise<{ ok: boolean; reason?: string }>),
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
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/inkorg' } }),
  Link: ({ to, children, className }: React.PropsWithChildren<{ to: string; className?: string }>) => <a href={to} className={className}>{children}</a>,
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
// No query provider here: Hem's tender list and the draft's own attachments render nothing.
vi.mock('@tanstack/react-query', async () => ({ useQuery: () => ({ data: [] }), QueryClientContext: (await import('react')).createContext(undefined) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { interpretation: null }, error: null }) }) }) }) },
}));
// The box's server function, answered by the test.
vi.mock('@/lib/person-draft.functions', () => ({
  chooseDraftHold: (input: { data: { threadId: string; channel: string; keep: string } }) => fx.choose!(input),
  keepDraftHold: async () => ({ ok: true }),
}));
import { Composer } from '@/components/estim/composer';
import { MobileThread } from '@/components/estim/mobile-thread';
import { HemPage } from '@/components/estim/v2/hem-page';
import { PERSON_DRAFT_TEXT } from '@/components/estim/person-draft-box';

afterEach(() => { cleanup(); fx.data = null; fx.store = null; fx.choose = null; });

const TID = '33333333-3333-4333-8333-333333333333';
const CUSTOMER_AT = '2026-12-14T10:00:00.000Z';
const PERSON = 'Hej Anna! Vi kan komma på torsdag.';
const SUGGESTION = 'Hej Anna! Vi kan komma på tisdag förmiddag i stället.';
const REGION = PERSON_DRAFT_TEXT.region;

type Opts = {
  parts?: string[]; channel?: 'email' | 'wa' | 'sms'; draft?: Record<string, unknown>; holds?: Partial<DraftHoldRow>[] | null;
  customerText?: string; quote?: boolean;
};
function snapshot({ parts = ['email', 'whatsapp'], channel = 'email', draft = {}, holds = [{}], customerText = 'Torsdag passar inte, går tisdag?', quote = false }: Opts = {}) {
  const msg = (id: string, from: string, text: string, at: string) => ({
    id, thread_id: TID, company_id: 'c1', from, channel, text, sent_at: at, created_at: at, delivery_status: 'sent', attachments: [], attachment_files: null,
  });
  return {
    platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 }, profile: { display_name: 'Kim Test' },
    threads: [{ id: TID, company_id: 'c1', customer_id: 'k1', channel, status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: CUSTOMER_AT, last_message_at: CUSTOMER_AT, created_at: '2026-12-14T08:00:00Z', updated_at: CUSTOMER_AT }],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '0701234567', address: '', place: '' }],
    messages: [msg('m1', 'kund', 'Hej! Kan ni byta elcentral?', '2026-12-14T08:00:00.000Z'), msg('m2', 'vv', 'Hej Anna, vi kan komma på torsdag.', '2026-12-14T09:00:00.000Z'), msg('m3', 'kund', customerText, CUSTOMER_AT)],
    quotes: quote ? [{ id: 'q1', company_id: 'c1', thread_id: TID, nr: '1002', version: 1, owners: 1, add_on: false, prisform: 'ungefar', lines: [{ t: 'Elarbete', typ: 'arbete', q: 4, u: 'h', p: 650, rot: true }], status: 'utkast', created_at: '2026-12-14T08:30:00Z' }] : [],
    drafts: [{ thread_id: TID, company_id: 'c1', text: PERSON, variant: 'std', channel, attachments: [], edited: true, warnings: [], needs_review: true, document_ids: null, created_at: CUSTOMER_AT, updated_at: CUSTOMER_AT, ...draft }],
    moments: [], audit: [], channels: [],
    draftHolds: (holds ?? []).map((h) => ({ thread_id: TID, person_text: PERSON, by_person: true, held_at: CUSTOMER_AT, ai_text: SUGGESTION, ai_warnings: [], ai_at: CUSTOMER_AT, ...h })),
    features: parts.length ? { on: [], parts: { PERSON_DRAFT_KEEP: parts }, testCompany: false, testCompanies: true } : undefined,
  };
}

function setup(opts: Opts = {}, answer: { ok: boolean; reason?: string } = { ok: true }) {
  const store = createRealStore();
  const write = vi.fn(async (_input: unknown) => ({ id: null }));
  const reload = vi.fn(async () => {});
  store.connect(write, reload);
  const ai = {
    interpret: vi.fn(async (..._args: unknown[]) => null as unknown),
    write: vi.fn(async (..._args: unknown[]) => ({ text: SUGGESTION, warnings: [], needs_review: false }) as unknown),
  };
  store.connectAi(ai);
  const hold = vi.fn(async (_id: string, _channel: 'email' | 'whatsapp') => ({ ok: true }) as unknown);
  store.connectDraftHold(hold);
  const data = snapshot(opts);
  store.hydrate(data as never);
  fx.store = store;
  fx.data = data;
  const choose = vi.fn(async (_input: ChooseInput) => answer);
  fx.choose = choose;
  return { store, write, reload, ai, hold, choose };
}

function useThread() {
  return useSyncExternalStore(fx.store!.subscribe, fx.store!.getSnapshot).threads[0];
}
function ComposerView() { const t = useThread(); return t ? <Composer thread={t} /> : null; }
function MobileView() { const t = useThread(); return t ? <MobileThread thread={t} /> : null; }
/** The composer, the mobile thread and Hem's review, each with the store's current thread. */
const views = { composer: ComposerView, mobile: MobileView, hem: HemPage };
type View = keyof typeof views;
function show(view: View) {
  const Live = views[view];
  const out = render(<Live />);
  // Hem shows the draft and the box once the review is open.
  if (view === 'hem') {
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    // In the new look the box sits behind "Sparad text" in the draft's button row.
    const saved = screen.queryByRole('button', { name: 'Sparad text' });
    if (saved && saved.getAttribute('aria-expanded') !== 'true') fireEvent.click(saved);
  }
  return out;
}
const box = () => screen.queryByRole('region', { name: REGION });
const inBox = () => within(screen.getByRole('region', { name: REGION }));

describe.each(['composer', 'mobile', 'hem'] as const)('the box in the %s', (view) => {
  it('with a suggestion: offers "Visa förslaget", "Använd AI:s text" and "Behåll min text" above the person\'s draft', () => {
    setup();
    show(view);
    const region = screen.getByRole('region', { name: REGION });
    expect(region.textContent).toContain(PERSON_DRAFT_TEXT.suggestion);
    expect(region.textContent).not.toContain('Inget skickas till kunden.');
    const r = inBox();
    expect(r.getByRole('button', { name: PERSON_DRAFT_TEXT.show })).toBeTruthy();
    expect(r.getByRole('button', { name: PERSON_DRAFT_TEXT.useAi })).toBeTruthy();
    expect(r.getByRole('button', { name: PERSON_DRAFT_TEXT.keepMine })).toBeTruthy();
    // The suggestion is shown only on request; the person's text stays the draft.
    expect(region.textContent).not.toContain(SUGGESTION);
    fireEvent.click(r.getByRole('button', { name: PERSON_DRAFT_TEXT.show }));
    expect(region.textContent).toContain(SUGGESTION);
    expect(r.getByRole('button', { name: PERSON_DRAFT_TEXT.hide }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(r.getByRole('button', { name: PERSON_DRAFT_TEXT.hide }));
    expect(region.textContent).not.toContain(SUGGESTION);
    expect(fx.store!.getSnapshot().drafts[TID]?.text).toBe(PERSON);
  });

  it.each([['useAi', 'ai'], ['keepMine', 'discard']] as const)('"%s" saves the choice through the server, reads again and sends nothing', async (button, keep) => {
    const { choose, reload, write, ai } = setup();
    show(view);
    await act(async () => { fireEvent.click(inBox().getByRole('button', { name: PERSON_DRAFT_TEXT[button] })); });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(choose).toHaveBeenCalledExactlyOnceWith({ data: { threadId: TID, channel: 'email', keep } });
    expect(ai.write).not.toHaveBeenCalled();
    expect(write.mock.calls.some(([input]) => (input as { kind?: string }).kind === 'send')).toBe(false);
    expect(fx.store!.getSnapshot().drafts[TID]?.busy).toBeFalsy();
  });

  it('a refused choice says so and leaves the draft as it was', async () => {
    setup({}, { ok: false, reason: 'stale' });
    show(view);
    await act(async () => { fireEvent.click(inBox().getByRole('button', { name: PERSON_DRAFT_TEXT.useAi })); });
    expect((await screen.findByRole('alert')).textContent).toBe(PERSON_DRAFT_TEXT.failed);
    expect(fx.store!.getSnapshot().drafts[TID]?.text).toBe(PERSON);
  });

  it('on WhatsApp the choice names the whatsapp part', async () => {
    const { choose } = setup({ channel: 'wa' });
    show(view);
    await act(async () => { fireEvent.click(inBox().getByRole('button', { name: PERSON_DRAFT_TEXT.keepMine })); });
    await waitFor(() => expect(choose).toHaveBeenCalledExactlyOnceWith({ data: { threadId: TID, channel: 'whatsapp', keep: 'discard' } }));
  });

  it('is not there with the flag off, or for a channel it does not cover', () => {
    for (const opts of [{ parts: [] }, { parts: ['whatsapp'] }, { parts: ['email'], channel: 'wa' }] as Opts[]) {
      setup(opts);
      const out = show(view);
      expect(box(), JSON.stringify(opts)).toBeNull();
      out.unmount();
    }
  });

  it('is not there for the AI\'s own hold, a hold from an earlier customer message, or one the company already answered', () => {
    for (const hold of [{ by_person: false }, { held_at: '2026-12-14T08:00:00.000Z' }, { held_at: 'utan tid' }] as Partial<DraftHoldRow>[]) {
      setup({ holds: [hold] });
      const out = show(view);
      expect(box(), JSON.stringify(hold)).toBeNull();
      out.unmount();
    }
  });

  it('with no suggestion (a price waited) the warnings say why and only "Behåll min text" is offered', () => {
    setup({ holds: [{ ai_text: null, ai_warnings: ['Pris saknas: Flytta elcentral'] }] });
    show(view);
    const region = screen.getByRole('region', { name: REGION });
    expect(region.textContent).toContain(PERSON_DRAFT_TEXT.kept);
    expect(region.textContent).toContain('Pris saknas: Flytta elcentral');
    const r = inBox();
    expect(r.queryByRole('button', { name: PERSON_DRAFT_TEXT.show })).toBeNull();
    expect(r.queryByRole('button', { name: PERSON_DRAFT_TEXT.useAi })).toBeNull();
    expect(r.getByRole('button', { name: PERSON_DRAFT_TEXT.keepMine })).toBeTruthy();
  });

  it('when the person\'s text is not in the draft, "Ta tillbaka min text" puts it back', async () => {
    const { choose } = setup({ draft: { text: SUGGESTION, edited: false, needs_review: false } });
    show(view);
    expect(screen.getByRole('region', { name: REGION }).textContent).toContain(PERSON_DRAFT_TEXT.undo);
    await act(async () => { fireEvent.click(inBox().getByRole('button', { name: PERSON_DRAFT_TEXT.takeBack })); });
    await waitFor(() => expect(choose).toHaveBeenCalledExactlyOnceWith({ data: { threadId: TID, channel: 'email', keep: 'person' } }));
  });

  // THANKS_NO_REPLY: a draft put back after a customer's thanks (the hold is then deleted) looks like any waiting
  // draft. Nothing tells the craftsman about the thanks.
  it('shows nothing about a customer\'s thanks next to a restored draft', () => {
    const customerText = 'Perfekt, tusen tack!';
    setup({ holds: null, customerText });
    show(view);
    expect(box()).toBeNull();
    const shown = (document.body.textContent ?? '').replaceAll(customerText, '').replaceAll(PERSON, '');
    expect(shown).not.toMatch(/\btack|\bthank|inget (nytt )?svar behövs|bara tackar|bekräftar/i);
  });
});

describe('the rules', () => {
  // SMS threads are hidden in the app; the flag's parts are email and whatsapp only.
  it('cover email and WhatsApp only, and hold only a person\'s non-empty text', () => {
    expect([holdPart('email'), holdPart('wa'), holdPart('sms'), holdPart('form')]).toEqual(['email', 'whatsapp', null, null]);
    expect(holdBeforeRewrite(true, { text: 'Hej', edited: true })).toBe(true);
    expect(holdBeforeRewrite(true, { text: 'Hej', manual: true })).toBe(true);
    expect(holdBeforeRewrite(true, { text: '  ', edited: true })).toBe(false);
    expect(holdBeforeRewrite(true, { text: 'Hej', edited: false })).toBe(false);
    expect(holdBeforeRewrite(false, { text: 'Hej', edited: true })).toBe(false);
  });
});

describe('the box\'s wording', () => {
  it('has no en dash and never the word "kanske"', () => {
    for (const text of [...Object.values(PERSON_DRAFT_TEXT), HOLD_REFUSED]) {
      expect(text).not.toContain('–');
      expect(text.toLowerCase()).not.toMatch(/\bkanske\b/);
    }
  });
});

describe('"Försök igen" in the store', () => {
  it('holds a person\'s text first (estim_draft_hold_keep), then writes the new reply', async () => {
    const { store, hold, ai } = setup({ quote: true });
    const order: string[] = [];
    hold.mockImplementation(async () => { order.push('hold'); return { ok: true }; });
    ai.write.mockImplementation(async () => { order.push('write'); return { text: SUGGESTION, warnings: [], needs_review: false }; });
    store.retryAi(TID);
    await waitFor(() => expect(ai.write).toHaveBeenCalled());
    expect(order).toEqual(['hold', 'write']);
    expect(hold).toHaveBeenCalledExactlyOnceWith(TID, 'email');
  });

  it.each([{ ok: false, reason: 'failed' }, { ok: false }, null])('rewrites nothing when the hold answers %j, and says why', async (answer) => {
    const { store, hold, ai } = setup({ quote: true });
    hold.mockImplementation(async () => answer);
    store.retryAi(TID);
    await waitFor(() => expect(store.getSnapshot().toast).toBe(HOLD_REFUSED));
    expect(ai.write).not.toHaveBeenCalled();
    expect(store.getSnapshot().drafts[TID]).toMatchObject({ text: PERSON, edited: true });
    await waitFor(() => expect(store.getSnapshot().drafts[TID]?.busy).toBeFalsy());
  });

  it('a thrown hold call is refused the same way', async () => {
    const { store, hold, ai } = setup({ quote: true });
    hold.mockImplementation(async () => { throw new Error('network'); });
    store.retryAi(TID);
    await waitFor(() => expect(store.getSnapshot().toast).toBe(HOLD_REFUSED));
    expect(ai.write).not.toHaveBeenCalled();
  });

  it('without a quote the request flow is not run either when the hold is refused', async () => {
    const { store, hold, ai } = setup();
    hold.mockImplementation(async () => ({ ok: false, reason: 'failed' }));
    store.retryAi(TID);
    await waitFor(() => expect(store.getSnapshot().toast).toBe(HOLD_REFUSED));
    expect(ai.interpret).not.toHaveBeenCalled();
    expect(ai.write).not.toHaveBeenCalled();
  });

  it('a missing function (SQL not applied) is today\'s flow: the reply is written', async () => {
    const { store, hold, ai } = setup({ quote: true });
    hold.mockImplementation(async () => ({ ok: false, reason: 'missing' }));
    store.retryAi(TID);
    await waitFor(() => expect(ai.write).toHaveBeenCalled());
  });

  it('holds nothing with the flag off, for another channel or for an untouched AI draft: today\'s flow', async () => {
    for (const opts of [{ parts: [] }, { parts: ['whatsapp'] }, { parts: ['email'], channel: 'wa' }, { draft: { edited: false } }] as Opts[]) {
      const { store, hold, ai } = setup({ quote: true, ...opts });
      store.retryAi(TID);
      await waitFor(() => expect(ai.write, JSON.stringify(opts)).toHaveBeenCalled());
      expect(hold, JSON.stringify(opts)).not.toHaveBeenCalled();
    }
  });
});

describe('the server side refuses with the flag off', () => {
  /** A database that records every read and call; nothing should reach it while the flag is off. */
  function fakeDb(rows: Record<string, unknown> = {}) {
    const used: string[] = [];
    const db = {
      from: (table: string) => {
        used.push(`from ${table}`);
        const q = {
          select: () => q, eq: () => q,
          maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
          then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve),
        };
        return q;
      },
      rpc: async (name: string, args: unknown) => { used.push(`rpc ${name} ${JSON.stringify(args)}`); return { data: { ok: true }, error: null }; },
    };
    return { db, used };
  }
  const input = { threadId: TID, channel: 'email' as const };

  it.each([{}, { PERSON_DRAFT_KEEP: 'off' }, { PERSON_DRAFT_KEEP: 'whatsapp' }, { PERSON_DRAFT_KEEP: 'test' }, { TEST_COMPANY: '0', PERSON_DRAFT_KEEP: 'test' }])('with %j both actions refuse before any read or call', async (env) => {
    const runs = [(db: unknown) => chooseDraftHoldFor(db, { ...input, keep: 'ai' }, env), (db: unknown) => keepDraftHoldFor(db, input, env)];
    for (const run of runs) {
      const { db, used } = fakeDb({ threads: { channel: 'email' } });
      await expect(run(db)).rejects.toThrow(FEATURE_OFF_MESSAGE);
      expect(used).toEqual([]);
    }
  });

  it('in test mode an unticked company is refused after reading only its tick', async () => {
    const { db, used } = fakeDb({ threads: { channel: 'email' } });
    await expect(keepDraftHoldFor(db, input, { TEST_COMPANY: '1', PERSON_DRAFT_KEEP: 'test' })).rejects.toThrow(FEATURE_OFF_MESSAGE);
    expect(used).toEqual(['from feature_tests']);
  });

  it('live for the channel: the thread is checked, then the database function is called', async () => {
    const env = { PERSON_DRAFT_KEEP: 'email' };
    let { db, used } = fakeDb({ threads: { channel: 'email' } });
    await expect(chooseDraftHoldFor(db, { ...input, keep: 'discard' }, env)).resolves.toEqual({ ok: true });
    expect(used).toEqual(['from threads', `rpc estim_draft_hold_choose {"tid":"${TID}","keep":"discard"}`]);
    ({ db, used } = fakeDb({ threads: { channel: 'email' } }));
    await expect(keepDraftHoldFor(db, input, env)).resolves.toEqual({ ok: true });
    expect(used).toEqual(['from threads', `rpc estim_draft_hold_keep {"tid":"${TID}"}`]);
    // A thread on another channel than the part that was checked is refused without a call.
    ({ db, used } = fakeDb({ threads: { channel: 'wa' } }));
    await expect(keepDraftHoldFor(db, input, env)).resolves.toEqual({ ok: false, reason: 'invalid' });
    expect(used).toEqual(['from threads']);
  });

  it('loadWorkspace reads no holds with the flag off', async () => {
    const row = { thread_id: TID, person_text: PERSON, by_person: true, held_at: CUSTOMER_AT, ai_text: null, ai_warnings: [5, 'Pris saknas: X'], ai_at: null };
    const { db, used } = fakeDb({ draft_person_holds: [row] });
    await expect(readDraftHolds(db, 'c1', null, {})).resolves.toEqual([]);
    expect(used).toEqual([]);
    await expect(readDraftHolds(db, 'c1', null, { PERSON_DRAFT_KEEP: 'email' })).resolves.toEqual([{ ...row, ai_warnings: ['Pris saknas: X'] }]);
  });
});
