// Cases in one conversation in the browser (#362 step 5, flag CASES, part per thread channel): the v2 inbox's one card
// per conversation, the case labels, the messages of every case with their tags, the per-message menu that replaces
// "Flytta till nytt ärende", the choice box, the read-only facts from earlier cases, the won card and the mark-won dialog; and that with
// the flag off, a missing table or an uncovered channel every one of them is today's. Synthetic data only.
import type { Json } from '@/integrations/supabase/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { createRealStore } from '@/lib/real-store';
import { BORROWED_PREFIX, CASE_REFUSAL_TEXT, CASE_TEXT, WON_OPEN_TEXT, type CaseActionResult } from '@/lib/case-conversations';
import { COMPLETE_CASE_TEXTS } from '@/lib/thread-cases';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  calls: [] as { fn: string; data: unknown }[],
  answer: { ok: true, action: 'move', threadId: null } as unknown,
  newUi: false,
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: fx.data, realStore: fx.store, mutate: async () => null }) }));
vi.mock('@/lib/new-ui', async orig => ({ ...(await orig<typeof import('@/lib/new-ui')>()), useNewUi: () => fx.newUi }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/inkorg' } }),
  Link: ({ to, children, className }: React.PropsWithChildren<{ to: string; className?: string }>) => <a href={to} className={className}>{children}</a>,
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
vi.mock('@tanstack/react-query', async () => ({ useQuery: () => ({ data: [] }), useQueryClient: () => ({ invalidateQueries: () => {} }), QueryClientContext: (await import('react')).createContext(undefined) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { interpretation: null }, error: null }) }) }) }) },
}));
vi.mock('@/components/estim/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <main className="ui-v2">{children}</main> }));
vi.mock('@/components/estim/new-request', () => ({ NewRequest: () => null }));
vi.mock('@/components/estim/samtal-inbox', () => ({ SamtalCallPane: () => null, SamtalCallDetails: () => null, SamtalCallTasks: () => null }));
vi.mock('@/components/estim/samtal-inbox-data', () => ({ SAMTAL_ITEM: 'samtal:', pendingCallThreads: () => [], useSamtalCalls: () => [] }));
// The menu's and the box's server functions, answered by the test.
vi.mock('@/lib/case-conversations.functions', () => {
  const fn = (name: string) => async (input: { data: unknown }) => {
    fx.calls.push({ fn: name, data: input.data });
    return fx.answer;
  };
  return {
    moveCaseMessageFn: fn('moveCaseMessageFn'), linkCaseMessageFn: fn('linkCaseMessageFn'), newCaseFromMessageFn: fn('newCaseFromMessageFn'),
    chooseCaseFn: fn('chooseCaseFn'),
  };
});
vi.mock('@/lib/thread-cases.functions', () => ({
  completeCase: async (input: { data: unknown }) => { fx.calls.push({ fn: 'completeCase', data: input.data }); return { ok: true, completedAt: '2026-12-14T12:00:00Z', already: false }; },
}));
import { InboxV2 } from '@/components/estim/v2/inbox-v2';
import { InboxList } from '@/components/estim/inbox-list';
import { StatusCard } from '@/components/estim/status-card';
import { ContextPanel } from '@/components/estim/context-panel';
import { WorkspaceContext } from '@/components/estim/workspace-context';

/** Renders inside the workspace context too: the conversation view reads it without requiring a provider. */
function show(ui: React.ReactElement) {
  return render(<WorkspaceContext.Provider value={{ mode: 'real', data: fx.data, realStore: fx.store, mutate: async () => null } as never}>{ui}</WorkspaceContext.Provider>);
}

afterEach(() => { cleanup(); fx.data = null; fx.store = null; fx.calls = []; fx.answer = { ok: true, action: 'move', threadId: null }; fx.newUi = false; });

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const OLD = '33333333-3333-4333-8333-333333333333';

type Opts = { parts?: string[]; channel?: 'email' | 'wa'; tables?: boolean; statusA?: string; draftA?: string; choice?: string | null; facts?: string[][]; borrowed?: Json };
function snapshot({ parts = ['email'], channel = 'email', tables = true, statusA = 'skickad', draftA, choice = 'vantar', facts = [], borrowed }: Opts = {}) {
  const msg = (id: string, tid: string, from: string, text: string, at: string) => ({
    id, thread_id: tid, company_id: 'c1', from, channel, text, sent_at: at, created_at: at, delivery_status: 'sent', attachments: from === 'vv' && id === 'm2' ? [] : [], attachment_files: null,
  });
  const th = (id: string, job: string, status: string, at: string, extra: Record<string, unknown> = {}) => ({
    id, company_id: 'c1', customer_id: 'k1', channel, status, read: true, autopilot: false, whatsapp_auto_override: null, job, place: '', why: '', asks: [], facts: [],
    pending_sender: null, suggested_merge_thread_id: null, last_customer_wa_at: at, last_message_at: at, created_at: at, updated_at: at, ...extra,
  });
  const draft = (tid: string, text: string, at: string) => ({ thread_id: tid, company_id: 'c1', text, variant: 'std', channel, attachments: [], edited: false, warnings: [], needs_review: false, document_ids: null, created_at: at, updated_at: at });
  return {
    platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 }, profile: { display_name: 'Kim Test' },
    threads: [
      th(B, 'Laddbox', 'svar', '2026-12-14T10:00:00.000Z', { facts }),
      th(A, 'Re: Fråga om el', statusA, '2026-12-14T09:00:00.000Z'),
      th(OLD, 'Uttag och laddbox', 'vunnen', '2026-11-01T09:00:00.000Z'),
    ],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '0701234567', address: '', place: '' }],
    messages: [
      msg('m0', OLD, 'kund', 'Kan ni sätta upp en laddbox?', '2026-11-01T08:00:00.000Z'),
      msg('m1', A, 'kund', 'Hej! Kan ni byta elcentral?', '2026-12-14T08:00:00.000Z'),
      msg('m2', A, 'vv', 'Här är offerten.', '2026-12-14T09:00:00.000Z'),
      msg('m3', B, 'kund', 'Jag vill också ha en laddbox. När kan ni börja med elcentralen?', '2026-12-14T10:00:00.000Z'),
    ],
    quotes: [
      { id: 'q1', company_id: 'c1', thread_id: A, nr: '1002', version: 1, owners: 1, add_on: false, prisform: 'ungefar', lines: [{ t: 'Elarbete', typ: 'arbete', q: 4, u: 'h', p: 650, rot: true }], status: 'skickad', created_at: '2026-12-14T08:30:00Z' },
      { id: 'q0', company_id: 'c1', thread_id: OLD, nr: '1004', version: 1, owners: 1, add_on: false, prisform: 'ungefar', lines: [], status: 'skickad', created_at: '2026-11-01T08:30:00Z' },
    ],
    drafts: [draft(B, 'Hej Anna! Vi återkommer om laddboxen.', '2026-12-14T10:05:00.000Z'), ...(draftA !== undefined ? [draft(A, draftA, '2026-12-14T10:06:00.000Z')] : [])],
    moments: [], audit: [], channels: [],
    cases: tables ? [] : null,
    caseChannels: tables ? ['email', 'whatsapp'].filter(p => parts.includes(p)) : [],
    caseConversations: tables ? {
      conversations: [{ thread_id: A, conversation_id: A }, { thread_id: B, conversation_id: A }],
      links: [{ message_id: 'm3', thread_id: A, evidence: ['När kan ni börja med elcentralen?'], linked_by: 'ai' }],
      choices: choice ? [{ thread_id: B, parent_thread_id: A, state: choice }] : [],
      titles: [{ id: A, job_title: 'Byte av elcentral' }, { id: B, job_title: null }],
      borrowed: borrowed === undefined ? [] : [{ id: B, borrowed }],
    } : null,
    features: parts.length ? { on: [], parts: { CASES: parts }, testCompany: false, testCompanies: true } : undefined,
  };
}

function setup(opts: Opts = {}) {
  const store = createRealStore();
  const reload = vi.fn(async () => {});
  store.connect(vi.fn(async () => ({ id: null })), reload);
  store.connectAi({ interpret: vi.fn(async () => null), write: vi.fn(async () => null) } as never);
  const data = snapshot(opts);
  store.hydrate(data as never);
  fx.store = store;
  fx.data = data;
  return { store, reload };
}

const cards = () => screen.getAllByTestId('inbox-card');
/** Opens the first card; a customer with several conversations opens on the overview, so the entry is opened too. */
function openFirstCard() {
  fireEvent.click(cards()[0]!);
  const entry = screen.queryByRole('button', { name: 'Laddbox +1 till' }) ?? screen.queryByRole('button', { name: 'Laddbox' });
  if (entry) fireEvent.click(entry);
}
function openMenu(trigger: HTMLElement) { fireEvent.keyDown(trigger, { key: 'Enter' }); }

describe('the inbox list', () => {
  it('flag on: one card for the conversation, titled by the waiting case with "+1 till"', () => {
    setup();
    show(<InboxV2 />);
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Alla' })); });
    const card = cards()[0]!;
    expect(card.textContent).toContain('Laddbox +1 till');
    // The customer has two conversations: this one and the won one under Vunna.
    expect(card.textContent).toContain('2 konversationer');
  });

  it('flag off, a missing table or an uncovered channel: the card is today\'s (the newest thread, every thread counted)', () => {
    for (const opts of [{ parts: [] }, { tables: false }, { parts: ['email'], channel: 'wa' }] as Opts[]) {
      setup(opts);
      const out = show(<InboxV2 />);
      act(() => { fireEvent.click(screen.getByRole('button', { name: 'Alla' })); });
      const card = cards()[0]!;
      expect(card.textContent, JSON.stringify(opts)).toContain('Laddbox');
      expect(card.textContent, JSON.stringify(opts)).not.toContain('+1 till');
      expect(card.textContent, JSON.stringify(opts)).toContain('3 konversationer');
      out.unmount();
    }
  });

  it('the older list: one card per conversation with its title; flag off, no title line', () => {
    setup();
    const threads = fx.store!.getSnapshot().threads;
    const out = show(<InboxList threads={threads} selected="" filter="alla" onFilter={() => {}} onSelect={() => {}} onSimulate={() => {}} real />);
    expect(out.container.querySelector('.case-card-title')?.textContent).toBe('Laddbox +1 till');
    out.unmount();
    setup({ parts: [] });
    const off = show(<InboxList threads={fx.store!.getSnapshot().threads} selected="" filter="alla" onFilter={() => {}} onSelect={() => {}} onSimulate={() => {}} real />);
    expect(off.container.querySelector('.case-card-title')).toBeNull();
  });
});

describe('the conversation', () => {
  it('shows the cases as labels and every case\'s messages in time order, each customer message tagged', () => {
    setup();
    show(<InboxV2 />);
    openFirstCard();
    const labels = within(screen.getByRole('region', { name: CASE_TEXT.labels }));
    const first = labels.getByRole('listitem', { name: 'Byte av elcentral #1002' });
    expect(first.textContent).toContain('Offert #1002');
    expect(first.textContent).toContain('Pågår');
    expect(labels.getByRole('listitem', { name: 'Laddbox' }).textContent).toContain('Pågår');
    const conv = screen.getByRole('region', { name: 'Meddelanden' });
    const text = conv.textContent ?? '';
    expect(text.indexOf('Kan ni byta elcentral')).toBeLessThan(text.indexOf('Här är offerten'));
    expect(text.indexOf('Här är offerten')).toBeLessThan(text.indexOf('också ha en laddbox'));
    expect(text).toContain('Gäller: Laddbox, Byte av elcentral #1002');
    expect(text).toContain('Gäller: Byte av elcentral #1002');
    // The three dots replace "Flytta till nytt ärende".
    expect(screen.queryByRole('button', { name: 'Flytta till nytt ärende' })).toBeNull();
    expect(screen.getAllByRole('button', { name: CASE_TEXT.menu })).toHaveLength(2);
    // The draft is the case of the newest customer message, and says so.
    expect(screen.getByText(`${CASE_TEXT.replyingTo}: Laddbox`)).toBeTruthy();
  });

  it('flag off: no labels, no tags, and "Flytta till nytt ärende" as today', () => {
    setup({ parts: [] });
    show(<InboxV2 />);
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Alla' })); });
    openFirstCard();
    expect(screen.queryByRole('region', { name: CASE_TEXT.labels })).toBeNull();
    expect(screen.queryByRole('button', { name: CASE_TEXT.menu })).toBeNull();
    expect(screen.queryByText(/^Gäller:/)).toBeNull();
    expect(screen.queryByRole('region', { name: CASE_TEXT.choiceRegion })).toBeNull();
  });

  it('the menu moves one message to another case through the server and reads again', async () => {
    const { reload } = setup();
    show(<InboxV2 />);
    openFirstCard();
    const triggers = screen.getAllByRole('button', { name: CASE_TEXT.menu });
    openMenu(triggers[1]!);
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitem').map(i => i.textContent);
    expect(items).toEqual([CASE_TEXT.move, CASE_TEXT.linkOff, CASE_TEXT.newCase]);
    fireEvent.click(within(menu).getByRole('menuitem', { name: CASE_TEXT.move }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Byte av elcentral #1002' }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: CASE_TEXT.confirm })); });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(fx.calls).toEqual([{ fn: 'moveCaseMessageFn', data: { threadId: B, messageId: 'm3', targetId: A, channel: 'email' } }]);
  });

  it('"Gäller också…" links the first message to the other case; "Nytt ärende av detta meddelande" asks first', async () => {
    setup();
    show(<InboxV2 />);
    openFirstCard();
    openMenu(screen.getAllByRole('button', { name: CASE_TEXT.menu })[0]!);
    let menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(i => i.textContent)).toEqual([CASE_TEXT.move, CASE_TEXT.linkOn, CASE_TEXT.newCase]);
    fireEvent.click(within(menu).getByRole('menuitem', { name: CASE_TEXT.linkOn }));
    let dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Laddbox' }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: CASE_TEXT.confirm })); });
    await waitFor(() => expect(fx.calls).toHaveLength(1));
    expect(fx.calls[0]).toEqual({ fn: 'linkCaseMessageFn', data: { threadId: A, messageId: 'm1', caseId: B, on: true, channel: 'email' } });
    openMenu(screen.getAllByRole('button', { name: CASE_TEXT.menu })[0]!);
    menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: CASE_TEXT.newCase }));
    dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(CASE_TEXT.newCaseNote);
    fx.answer = { ok: true, action: 'new_case', threadId: B } satisfies CaseActionResult;
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: CASE_TEXT.newCase })); });
    await waitFor(() => expect(fx.calls).toHaveLength(2));
    expect(fx.calls[1]).toEqual({ fn: 'newCaseFromMessageFn', data: { threadId: A, messageId: 'm1', channel: 'email' } });
  });
});

describe('the choice box', () => {
  it('"Kunden nämner ett nytt jobb" offers the three choices and saves one', async () => {
    setup();
    show(<InboxV2 />);
    openFirstCard();
    const box = within(screen.getByRole('region', { name: CASE_TEXT.choiceRegion }));
    expect(box.getByText(CASE_TEXT.choiceTitle('Laddbox'))).toBeTruthy();
    fx.answer = { ok: true, action: 'samma', threadId: A } satisfies CaseActionResult;
    await act(async () => { fireEvent.click(box.getByRole('button', { name: CASE_TEXT.same })); });
    await waitFor(() => expect(fx.calls).toHaveLength(1));
    expect(fx.calls[0]).toEqual({ fn: 'chooseCaseFn', data: { threadId: B, choice: 'samma', channel: 'email' } });
    expect(fx.store!.getSnapshot().sel).toBe(A);
  });

  it('a refusal is said in Swedish in the box', async () => {
    setup();
    show(<InboxV2 />);
    openFirstCard();
    fx.answer = { ok: false, reason: 'has_quotes' } satisfies CaseActionResult;
    const box = within(screen.getByRole('region', { name: CASE_TEXT.choiceRegion }));
    await act(async () => { fireEvent.click(box.getByRole('button', { name: CASE_TEXT.own })); });
    expect((await box.findByRole('alert')).textContent).toBe(CASE_REFUSAL_TEXT.has_quotes);
  });

  it('after "Fråga kunden" only the two other choices remain; none at all once it is its own case', () => {
    setup({ choice: 'fraga' });
    const out = show(<InboxV2 />);
    openFirstCard();
    const box = within(screen.getByRole('region', { name: CASE_TEXT.choiceRegion }));
    expect(box.queryByRole('button', { name: CASE_TEXT.ask })).toBeNull();
    expect(box.getByText(CASE_TEXT.choiceAsked)).toBeTruthy();
    out.unmount();
    setup({ choice: 'eget' });
    show(<InboxV2 />);
    openFirstCard();
    expect(screen.queryByRole('region', { name: CASE_TEXT.choiceRegion })).toBeNull();
  });
});

describe('facts borrowed from an earlier case', () => {
  // The info line step 3 writes for a fact it used, and the fact itself in interpretation.borrowed_facts.
  const facts = [['info', 'Kunden vill ha det klart i januari'], ['info', `${BORROWED_PREFIX}Elcentral av märket Hager`]];
  const fact = (extra: Record<string, unknown> = {}) => ({
    id: 'b1', kind: 'installation', scope: 'plats', needed: false, text: 'Elcentral av märket Hager', source: 'hämtat', origin: 'arende',
    thread_id: OLD, quote_nr: '1004', source_address: 'Storgatan 1', source_place: null, place_key: 'storgatan 1',
    source_date: '2026-01-10T10:00:00Z', state: 'galler', confirmed_by: null, evidence: null, ...extra,
  });
  const borrowed = [fact(), fact({ id: 'b2', text: 'Kunden sa nej till detta', state: 'motsagd' })];
  const laddbox = () => fx.store!.getSnapshot().threads.find(t => t.id === B)!;
  const region = () => screen.queryByRole('region', { name: 'Från tidigare ärenden' });

  it('flag on: only in the details, read-only, with source and date, shown once; nothing above the draft', () => {
    setup({ facts, borrowed });
    const out = show(<ContextPanel thread={laddbox()} />);
    const section = within(region()!);
    expect(section.getByText(/märket Hager/).textContent).toBe('Elcentral av märket Hager från #1004 Uttag och laddbox, 10 jan 2026');
    expect(section.queryByText(/sa nej/)).toBeNull();
    expect(section.queryByRole('button')).toBeNull();
    // The info line for the same fact is not shown a second time under "Uppgifter".
    expect(out.container.textContent).toContain('Kunden vill ha det klart i januari');
    expect(out.container.textContent).not.toContain(BORROWED_PREFIX);
    out.unmount();
    show(<InboxV2 />);
    openFirstCard();
    expect(screen.queryByText(/märket Hager/)).toBeNull();
  });

  it('a malformed value shows no section, and the facts stay as today', () => {
    for (const value of [{ b1: fact() }, [{ ...fact(), source: 'okänd' }], 'b1']) {
      setup({ facts, borrowed: value });
      const out = show(<ContextPanel thread={laddbox()} />);
      expect(region(), JSON.stringify(value)).toBeNull();
      expect(out.container.textContent).toContain(`${BORROWED_PREFIX}Elcentral av märket Hager`);
      out.unmount();
    }
  });

  it('flag off: no such section', () => {
    setup({ facts, borrowed, parts: [] });
    show(<ContextPanel thread={laddbox()} />);
    expect(region()).toBeNull();
  });
});

describe('won', () => {
  const won = () => fx.store!.getSnapshot().threads.find(t => t.id === A)!;

  it('the won card: flag on says questions stay and changes become add-ons; off it is today\'s', () => {
    setup({ statusA: 'vunnen' });
    const on = show(<StatusCard thread={won()} />);
    expect(on.container.textContent).toContain(WON_OPEN_TEXT);
    on.unmount();
    setup({ statusA: 'vunnen', parts: [] });
    const off = show(<StatusCard thread={won()} />);
    expect(off.container.textContent).toContain('Nya meddelanden från kunden startar en ny förfrågan.');
    expect(off.container.textContent).not.toContain(WON_OPEN_TEXT);
  });

  it('a won case is not locked: its draft opens the composer with the flag on', () => {
    setup({ statusA: 'vunnen', draftA: 'Hej! Vi börjar på måndag.' });
    act(() => { fx.store!.actions.update(s => { s.threads.find(t => t.id === A)!.msgs.push({ id: 'm4', from: 'kund', ch: 'email', time: '', sentAt: '2026-12-14T11:00:00.000Z', text: 'Vilken tid kommer ni?' }); }); });
    act(() => { fx.store!.actions.select(A); });
    show(<InboxV2 />);
    expect(screen.queryByText(WON_OPEN_TEXT)).toBeNull();
    expect((screen.getByRole('textbox', { name: 'AI-förslag till svar' }) as HTMLTextAreaElement).value).toBe('Hej! Vi börjar på måndag.');
  });

  it('the mark-won dialog: flag on says questions stay here; off it is today\'s', async () => {
    for (const [parts, text] of [[['email'], WON_OPEN_TEXT], [[], 'Nya meddelanden från kunden startar en separat konversation.']] as const) {
      setup({ parts: [...parts] });
      act(() => { fx.store!.actions.select(A); });
      const out = show(<InboxV2 />);
      openMenu(screen.getByRole('button', { name: 'Mer' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Markera vunnen' }));
      expect((await screen.findByRole('alertdialog')).textContent).toContain(text);
      out.unmount();
    }
  });

  it('"Markera som avslutad" on a won case asks first and says it cannot be reopened', async () => {
    setup({ statusA: 'vunnen' });
    show(<InboxV2 />);
    act(() => { fx.store!.actions.select(B); });
    const labels = within(screen.getByRole('region', { name: CASE_TEXT.labels }));
    const item = labels.getByRole('listitem', { name: 'Byte av elcentral #1002' });
    expect(item.textContent).toContain('Vunnen');
    fireEvent.click(within(item).getByRole('button', { name: COMPLETE_CASE_TEXTS.action }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('kan inte öppnas igen');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: COMPLETE_CASE_TEXTS.action })); });
    await waitFor(() => expect(fx.calls).toEqual([{ fn: 'completeCase', data: { threadId: A, channel: 'email' } }]));
  });
});

// IP-H (IR 6): one rule for where the choice shows, the choice waits while the AI works, and the draft's own line
// about the choice leaves while a box presents it.
import { caseChoiceInRow, caseConversationBusy, choiceWarnings } from '@/components/estim/case-conversation';
import { CASE_CHOICE_WAIT_PREFIX } from '@/lib/case-conversations';

describe('IP-H: the new-job choice is shown once', () => {
  it('sits in the draft row only with the new look, a real company and a shown reply box', () => {
    expect(caseChoiceInRow({ newUi: true, real: true, replyBox: true })).toBe(true);
    for (const o of [{ newUi: false, real: true, replyBox: true }, { newUi: true, real: false, replyBox: true }, { newUi: true, real: true, replyBox: false }]) {
      expect(caseChoiceInRow(o)).toBe(false);
    }
  });

  it('strips the choice line only while the conversation presents an open choice', () => {
    const line = `${CASE_CHOICE_WAIT_PREFIX} välj Lägg i samma offert, Eget ärende eller Fråga kunden.`;
    const open = { cases: [{ id: B, case: { conversation: { choice: { state: 'vantar' } } } }] } as never;
    const own = { cases: [{ id: B, case: { conversation: { choice: { state: 'eget' } } } }] } as never;
    expect(choiceWarnings(open, [line, 'Kontrollera adressen'])).toEqual(['Kontrollera adressen']);
    expect(choiceWarnings(own, [line])).toEqual([line]);
    expect(choiceWarnings(null, [line])).toEqual([line]);
  });

  it('is busy while any case of the conversation runs the AI', () => {
    const view = { cases: [{ id: A, status: 'skickad' }, { id: B, status: 'svar' }] } as never;
    expect(caseConversationBusy(view, {})).toBe(false);
    expect(caseConversationBusy(view, { [B]: { busy: true } })).toBe(true);
    expect(caseConversationBusy({ cases: [{ id: A, status: 'analys' }] } as never, {})).toBe(true);
  });

  it('the choice box waits with its reason while the AI works on another case', () => {
    const store = createRealStore();
    store.connect(vi.fn(async () => ({ id: null })), vi.fn(async () => {}));
    const data = snapshot({ statusA: 'analys' });
    // A fresh "analys" (an older one reads as stale and becomes "svar").
    data.threads[1] = { ...data.threads[1]!, updated_at: new Date().toISOString() };
    store.hydrate(data as never);
    fx.store = store; fx.data = data;
    show(<InboxV2 />);
    openFirstCard();
    const box = within(screen.getByRole('region', { name: CASE_TEXT.choiceRegion }));
    expect(box.getByText(CASE_TEXT.choiceBusy)).toBeTruthy();
    expect((box.getByRole('button', { name: CASE_TEXT.same }) as HTMLButtonElement).disabled).toBe(true);
    expect((box.getByRole('button', { name: CASE_TEXT.own }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the draft does not repeat the choice as a line to check while the box shows it', () => {
    const line = `${CASE_CHOICE_WAIT_PREFIX} välj Lägg i samma offert, Eget ärende eller Fråga kunden.`;
    const store = createRealStore();
    store.connect(vi.fn(async () => ({ id: null })), vi.fn(async () => {}));
    store.connectAi({ interpret: vi.fn(async () => null), write: vi.fn(async () => null) } as never);
    const data = snapshot();
    data.drafts[0] = { ...data.drafts[0]!, warnings: [line, 'Kontrollera adressen'] as never, needs_review: true };
    store.hydrate(data as never);
    fx.store = store; fx.data = data;
    show(<InboxV2 />);
    openFirstCard();
    expect(screen.getByRole('region', { name: CASE_TEXT.choiceRegion })).toBeTruthy();
    expect(screen.queryByText(/välj Lägg i samma offert/)).toBeNull();
    expect(screen.getByText('Kontrollera adressen')).toBeTruthy();
  });
});

// IP-H (IR 6), the new look: the choice in the draft row, the row's warnings, the fallback line, phone and Hem.
import { GENERIC_WARNING } from '@/lib/warning-text';
import { MobileThread } from '@/components/estim/mobile-thread';
import { HemPage } from '@/components/estim/v2/hem-page';

describe('IP-H: the new-job choice in the new look', () => {
  const line = `${CASE_CHOICE_WAIT_PREFIX} välj Lägg i samma offert, Eget ärende eller Fråga kunden.`;
  /** A store whose drafting case B holds the given warnings for review; the conversation's other case A may run the AI. */
  function setupWith(warnings: string[], o: Opts & { busyA?: boolean; extraParts?: Record<string, string[]> } = {}) {
    const store = createRealStore();
    store.connect(vi.fn(async () => ({ id: null })), vi.fn(async () => {}));
    store.connectAi({ interpret: vi.fn(async () => null), write: vi.fn(async () => null) } as never);
    const data = snapshot(o);
    data.drafts[0] = { ...data.drafts[0]!, warnings: warnings as never, needs_review: true };
    if (o.busyA) data.threads[1] = { ...data.threads[1]!, status: 'analys', updated_at: new Date().toISOString() };
    if (o.extraParts && data.features) data.features = { ...data.features, parts: { ...data.features.parts, ...o.extraParts } };
    store.hydrate(data as never);
    fx.store = store; fx.data = data;
    return store;
  }

  it('the choice sits in the draft row, waits with its reason while the AI works, and the reason describes the buttons', () => {
    fx.newUi = true;
    setupWith([], { busyA: true });
    show(<InboxV2 />);
    openFirstCard();
    const region = screen.getByRole('region', { name: CASE_TEXT.choiceRegion });
    expect(region.closest('.draft-tool-panel')).toBeTruthy();
    const same = within(region).getByRole('button', { name: CASE_TEXT.same }) as HTMLButtonElement;
    expect(same.disabled).toBe(true);
    const why = within(region).getByText(CASE_TEXT.choiceBusy);
    expect(same.getAttribute('aria-describedby')).toBe(why.id);
    // Shown once: no box of its own above the reply.
    expect(screen.getAllByRole('region', { name: CASE_TEXT.choiceRegion })).toHaveLength(1);
  });

  it('the draft row lists the other lines to check, not the choice', () => {
    fx.newUi = true;
    setupWith([line, 'Kontrollera adressen']);
    show(<InboxV2 />);
    openFirstCard();
    expect(screen.queryByText(/välj Lägg i samma offert/)).toBeNull();
    expect(screen.getByText('Kontrollera adressen')).toBeTruthy();
  });

  for (const newUi of [true, false]) {
    it(`a draft held only for the choice still says why (${newUi ? 'new' : 'older'} look)`, () => {
      fx.newUi = newUi;
      setupWith([line]);
      show(<InboxV2 />);
      openFirstCard();
      expect(screen.queryByText(/välj Lägg i samma offert/)).toBeNull();
      expect(screen.getByText(GENERIC_WARNING)).toBeTruthy();
    });
  }

  it('the phone view leaves the choice out of its lines to check', () => {
    fx.newUi = true;
    const store = setupWith([line, 'Kontrollera adressen'], { extraParts: { SEND_WITH_WARNINGS: ['email'] } });
    const t = store.getSnapshot().threads.find(x => x.id === B)!;
    show(<MobileThread thread={t} />);
    expect(screen.queryByText(/välj Lägg i samma offert/)).toBeNull();
    expect(screen.getByText('Kontrollera adressen')).toBeTruthy();
  });

  it('Hem leaves the line out also after "Fråga kunden" (an open choice that does not wait)', () => {
    fx.newUi = true;
    setupWith([line, 'Kontrollera adressen'], { choice: 'fraga' });
    show(<HemPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /^Granska / })[0]!);
    expect(screen.queryByText(/välj Lägg i samma offert/)).toBeNull();
    expect(screen.getByText('Kontrollera adressen')).toBeTruthy();
  });
});
