// Follow-up PR #5 for punkt 34 (CASES): Hem (cases, PriceGapBox, short QuestionListBox row) and MobileThread/MobileInbox.
// Flag-off and uncovered channels must leave Hem and mobile unchanged. Synthetic data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CASE_CHOICE_WAIT_PREFIX } from '@/lib/case-conversations';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import { CASE_TEXT, WON_OPEN_TEXT, type CaseActionResult } from '@/lib/case-conversations';
import { pendingDraftThreads, unreadThreads } from '@/lib/hem';
import type { QuestionList } from '../../supabase/functions/_shared/question-list';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  calls: [] as { fn: string; data: unknown }[],
  answer: { ok: true, action: 'samma', threadId: null } as unknown,
  rpc: vi.fn(),
  mutate: vi.fn<(...args: unknown[]) => Promise<{ id: null }>>(async () => ({ id: null })),
  navigate: vi.fn(),
  openedHistory: [] as string[],
}));

vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({
    mode: 'real',
    data: fx.data,
    realStore: fx.store,
    mutate: (...args: unknown[]) => fx.mutate(...args),
    openThreadHistory: (id: string) => { fx.openedHistory.push(id); return () => {}; },
    threadHistoryLoaded: () => true,
  }),
}));
vi.mock('@/lib/new-ui', async orig => ({ ...(await orig<typeof import('@/lib/new-ui')>()), useNewUi: () => true }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fx.navigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/' } }),
  Link: ({ to, children, className }: React.PropsWithChildren<{ to: string; className?: string }>) => <a href={to} className={className}>{children}</a>,
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
vi.mock('@tanstack/react-query', async () => ({
  useQuery: () => ({ data: [] }),
  useQueryClient: () => ({ invalidateQueries: () => {} }),
  QueryClientContext: (await import('react')).createContext(undefined),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: (...args: unknown[]) => fx.rpc(...args),
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { interpretation: { items: [{ moment_name: 'Installation laddbox', quantity: 1, unit: 'st' }] } },
            error: null,
          }),
        }),
      }),
    }),
  },
}));
vi.mock('@/lib/case-conversations.functions', () => {
  const fn = (name: string) => async (input: { data: unknown }) => {
    fx.calls.push({ fn: name, data: input.data });
    return fx.answer;
  };
  return {
    moveCaseMessageFn: fn('moveCaseMessageFn'),
    linkCaseMessageFn: fn('linkCaseMessageFn'),
    newCaseFromMessageFn: fn('newCaseFromMessageFn'),
    chooseCaseFn: fn('chooseCaseFn'),
  };
});
vi.mock('@/lib/thread-cases.functions', () => ({
  completeCase: async (input: { data: unknown }) => {
    fx.calls.push({ fn: 'completeCase', data: input.data });
    return { ok: true, completedAt: '2026-12-14T12:00:00Z', already: false };
  },
}));

import { HemPage } from '@/components/estim/v2/hem-page';
import { MobileThread } from '@/components/estim/mobile-thread';
import { MobileInbox } from '@/components/estim/mobile-inbox';
import { WorkspaceContext } from '@/components/estim/workspace-context';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const QUESTIONS: QuestionList = {
  items: [
    { id: 'q1', text: 'Hur många uttag?', status: 'besvarad', asked: 1, asked_at: '2026-12-14T08:30:00Z', evidence: 'fyra uttag', likely: false },
    { id: 'q2', text: 'Var sitter elcentralen?', status: 'stalld', asked: 1, asked_at: '2026-12-14T08:30:00Z', evidence: null, likely: false },
    { id: 'q3', text: 'Finns det huvudsäkring 20 A?', status: 'oppen', asked: 0, asked_at: null, evidence: null, likely: false },
  ],
};

type Opts = {
  caseParts?: string[];
  questionParts?: string[];
  priceGapChannels?: string[];
  channel?: 'email' | 'wa';
  tables?: boolean;
  statusA?: string;
  statusB?: string;
  readA?: boolean;
  readB?: boolean;
  draftA?: { text: string; warn?: string[]; review?: boolean } | null;
  draftB?: { text: string; warn?: string[]; review?: boolean } | null;
  choice?: 'vantar' | 'fraga' | 'eget' | null;
  addOnB?: boolean;
  questionsForB?: QuestionList | null;
  quoteB?: boolean;
  moreParts?: Record<string, string[]>;
};

function snapshot(opts: Opts = {}) {
  const {
    caseParts = ['email'],
    questionParts = ['email'],
    priceGapChannels = [],
    moreParts = {},
    channel = 'email',
    tables = true,
    statusA = 'skickad',
    statusB = 'svar',
    readA = true,
    readB = true,
    draftA = null,
    draftB = { text: 'Hej Anna! Vi återkommer om laddboxen.' },
    choice = 'vantar',
    addOnB = false,
    questionsForB = null,
    quoteB = false,
  } = opts;
  const msg = (id: string, tid: string, from: string, text: string, at: string) => ({
    id, thread_id: tid, company_id: 'c1', from, channel, text, sent_at: at, created_at: at, delivery_status: 'sent', attachments: [], attachment_files: null,
  });
  const th = (id: string, job: string, status: string, read: boolean, at: string) => ({
    id, company_id: 'c1', customer_id: 'k1', channel, status, read, autopilot: false, whatsapp_auto_override: null, job, place: '', why: '', asks: [], facts: [],
    pending_sender: null, suggested_merge_thread_id: null, last_customer_wa_at: at, last_message_at: at, created_at: at, updated_at: at,
  });
  const mkDraft = (tid: string, d: { text: string; warn?: string[]; review?: boolean }, at: string) => ({
    thread_id: tid, company_id: 'c1', text: d.text, variant: 'std', channel, attachments: [], edited: false,
    warnings: d.warn ?? [], needs_review: Boolean(d.review ?? d.warn?.length), document_ids: null, created_at: at, updated_at: at,
  });
  const parts: Record<string, string[]> = {};
  if (caseParts.length) parts['CASES'] = caseParts;
  if (questionParts.length) parts['QUESTION_LIST'] = questionParts;
  Object.assign(parts, moreParts);
  const quotes = [
    { id: 'q1', company_id: 'c1', thread_id: A, nr: '1002', version: 1, owners: 1, add_on: false, prisform: 'ungefar', lines: [{ t: 'Elarbete', typ: 'arbete', q: 4, u: 'h', p: 650, rot: true }], status: 'skickad', created_at: '2026-12-14T08:30:00Z' },
    ...(quoteB ? [{ id: 'q2', company_id: 'c1', thread_id: B, nr: '1003', version: 1, owners: 1, add_on: addOnB, prisform: 'ungefar', lines: [{ t: 'Laddbox', typ: 'arbete', q: 2, u: 'h', p: 650, rot: true }], status: 'utkast', created_at: '2026-12-14T10:02:00Z' }] : []),
  ];
  return {
    platform: false,
    role: 'ägare',
    company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 },
    profile: { display_name: 'Kim Test' },
    threads: [
      th(B, 'Laddbox', statusB, readB, '2026-12-14T10:00:00.000Z'),
      th(A, 'Re: Fråga om el', statusA, readA, '2026-12-14T09:00:00.000Z'),
    ],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '0701234567', address: 'Storgatan 1', place: '' }],
    messages: [
      msg('m1', A, 'kund', 'Hej! Kan ni byta elcentral?', '2026-12-14T08:00:00.000Z'),
      msg('m2', A, 'vv', 'Här är offerten.', '2026-12-14T09:00:00.000Z'),
      msg('m3', B, 'kund', 'Jag vill också ha en laddbox. När kan ni börja med elcentralen?', '2026-12-14T10:00:00.000Z'),
    ],
    quotes,
    drafts: [
      ...(draftB ? [mkDraft(B, draftB, '2026-12-14T10:05:00.000Z')] : []),
      ...(draftA ? [mkDraft(A, draftA, '2026-12-14T10:06:00.000Z')] : []),
    ],
    moments: [],
    audit: [],
    channels: [],
    priceGapChannels,
    questionLists: questionsForB ? { [B]: questionsForB } : null,
    cases: tables ? (addOnB ? [{ thread_id: B, kind: 'tillagg', parent_thread_id: A, related_thread_id: null, completed_at: null }] : []) : null,
    caseChannels: tables ? ['email', 'whatsapp'].filter(p => caseParts.includes(p)) : [],
    caseConversations: tables ? {
      conversations: [{ thread_id: A, conversation_id: A }, { thread_id: B, conversation_id: A }],
      links: [{ message_id: 'm3', thread_id: A, evidence: ['När kan ni börja med elcentralen?'], linked_by: 'ai' }],
      choices: choice ? [{ thread_id: B, parent_thread_id: A, state: choice }] : [],
      titles: [{ id: A, job_title: 'Byte av elcentral' }, { id: B, job_title: null }],
    } : null,
    features: Object.keys(parts).length ? { on: [], parts, testCompany: false, testCompanies: true } : undefined,
  };
}

function setup(opts: Opts = {}) {
  const store = createRealStore();
  const reload = vi.fn(async () => {});
  const write = vi.fn(async () => ({ id: null }));
  store.connect(write, reload);
  const ai = { interpret: vi.fn(async () => null), write: vi.fn(async () => null) };
  store.connectAi(ai);
  const data = snapshot(opts);
  store.hydrate(data as never);
  fx.store = store;
  fx.data = data;
  return { store, reload, write, ai };
}

function show(ui: React.ReactElement) {
  const ws = {
    mode: 'real',
    data: fx.data,
    realStore: fx.store,
    mutate: (...args: unknown[]) => fx.mutate(...args),
    openThreadHistory: (id: string) => { fx.openedHistory.push(id); return () => {}; },
    threadHistoryLoaded: () => true,
  };
  return render(<WorkspaceContext.Provider value={ws as never}>{ui}</WorkspaceContext.Provider>);
}

afterEach(() => {
  cleanup();
  fx.data = null;
  fx.store = null;
  fx.calls = [];
  fx.answer = { ok: true, action: 'samma', threadId: null };
  fx.rpc.mockReset();
  fx.mutate.mockReset();
  fx.navigate.mockReset();
  fx.openedHistory = [];
});

describe('Hem with CASES, PriceGapBox and short QuestionListBox', () => {
  it('groups a multi-case conversation into one Hem item with CaseLabels, ReplyingTo and CaseChoiceBox', async () => {
    const { reload } = setup({
      statusA: 'svar',
      draftA: { text: 'Gammalt utkast om elcentralen.' },
      draftB: { text: '', warn: ['Kunden nämner ett nytt jobb: välj Lägg i samma offert, Eget ärende eller Fråga kunden.'], review: true },
      choice: 'vantar',
    });
    const snap = fx.store!.getSnapshot();
    expect(pendingDraftThreads(snap.threads, snap.drafts).map(t => t.id)).toEqual([B]);

    show(<HemPage />);
    // Only one Hem item for the whole conversation, titled "Laddbox +1 till" with "Nytt jobb" badge.
    expect(screen.getAllByRole('button', { name: 'Granska Anna Lind' })).toHaveLength(1);
    expect(screen.getByText('Laddbox +1 till')).toBeTruthy();
    expect(screen.getByText('Nytt jobb')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    // Case labels and ReplyingTo are visible inside Hem review.
    const labels = within(screen.getByRole('region', { name: CASE_TEXT.labels }));
    expect(labels.getByRole('listitem', { name: 'Byte av elcentral #1002' })).toBeTruthy();
    expect(labels.getByRole('listitem', { name: 'Laddbox' })).toBeTruthy();
    expect(screen.getByText(`${CASE_TEXT.replyingTo}: Laddbox`)).toBeTruthy();

    // CaseChoiceBox works directly on Hem.
    const box = within(screen.getByRole('region', { name: CASE_TEXT.choiceRegion }));
    // The title is the open panel's heading in the draft's tool row.
    expect(screen.getByText(CASE_TEXT.choiceTitle('Laddbox'))).toBeTruthy();
    fx.answer = { ok: true, action: 'samma', threadId: A } satisfies CaseActionResult;
    await act(async () => { fireEvent.click(box.getByRole('button', { name: CASE_TEXT.same })); });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(fx.calls).toEqual([{ fn: 'chooseCaseFn', data: { threadId: B, choice: 'samma', channel: 'email' } }]);
  });

  it('includes a waiting case_choices ("vantar") conversation on Hem even without a draft yet', () => {
    setup({ draftB: null, statusB: 'ai', choice: 'vantar' });
    const snap = fx.store!.getSnapshot();
    expect(pendingDraftThreads(snap.threads, snap.drafts).map(t => t.id)).toEqual([B]);
    show(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    expect(screen.getByRole('region', { name: CASE_TEXT.choiceRegion })).toBeTruthy();
  });

  it('shows "Tillägg till #nr" on Hem pending row and Offertutkast row when CASES is on', () => {
    setup({ addOnB: true, quoteB: true, choice: null });
    show(<HemPage />);
    expect(screen.getAllByText(/Tillägg till #1002/).length).toBeGreaterThanOrEqual(2);
  });

  it('includes a won case with a follow-up draft on Hem and unread won cases in Nya förfrågningar when CASES is on', () => {
    setup({ statusA: 'vunnen', statusB: 'ai', readA: false, draftA: { text: 'Vi kommer kl 08.' }, draftB: null, choice: null });
    const snap = fx.store!.getSnapshot();
    expect(pendingDraftThreads(snap.threads, snap.drafts).map(t => t.id)).toEqual([A]);
    expect(unreadThreads(snap.threads).map(t => t.id)).toEqual([A]);
  });

  it('asks for the price first: the "Nytt jobb" choice waits while the price box is shown, and comes back after it', () => {
    const waiting = { priceGapChannels: ['email'], moreParts: { PRICE_BEFORE_NEW_JOB: ['email'] }, draftB: { text: '', warn: ['Pris saknas: Installation laddbox', `${CASE_CHOICE_WAIT_PREFIX} välj Lägg i samma offert, Eget ärende eller Fråga kunden.`], review: true } };
    setup(waiting);
    show(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    expect(screen.getByRole('form', { name: 'Pris saknas' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Nytt jobb/ })).toBeNull();
    expect(screen.queryByRole('region', { name: CASE_TEXT.choiceRegion })).toBeNull();
    // Every button of the row waits for the price.
    expect(screen.queryByRole('group', { name: 'Stöd för svarsutkastet' })).toBeNull();
    // The reply is not edited from Hem either while the price waits.
    for (const edit of screen.getAllByRole('button', { name: /^Redigera sva/ })) expect((edit as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    // Flag off: the choice is offered beside the price box, as before.
    setup({ ...waiting, moreParts: {} });
    show(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    for (const edit of screen.getAllByRole('button', { name: /^Redigera sva/ })) expect((edit as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('button', { name: /^Nytt jobb/ })).toBeTruthy();
    cleanup();
    // No price is asked for: the choice is offered as before.
    setup({ moreParts: { PRICE_BEFORE_NEW_JOB: ['email'] } });
    show(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    expect(screen.getByRole('button', { name: /^Nytt jobb/ })).toBeTruthy();
  });

  it('shows PriceGapBox on Hem for an empty missing-price draft and saves without sending', async () => {
    fx.rpc.mockResolvedValue({ data: 1, error: null });
    const { ai, write } = setup({
      priceGapChannels: ['email'],
      choice: null,
      draftB: { text: '', warn: ['Pris saknas: Installation laddbox'], review: true },
    });
    show(<HemPage />);
    expect(screen.getByText('Pris saknas')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    const form = screen.getByRole('form', { name: 'Pris saknas' });
    expect(form).toBeTruthy();
    fireEvent.change(within(form).getByLabelText(/Arbete/), { target: { value: '3' } });
    fireEvent.change(within(form).getByLabelText(/Material/), { target: { value: '5000' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Spara pris och skriv svar' })); });
    await waitFor(() => expect(ai.write).toHaveBeenCalled());
    expect(fx.rpc).toHaveBeenCalledTimes(1);
    expect(ai.interpret).toHaveBeenCalledWith(B);
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps the questions on Hem behind the "Frågor" button of the tool row ("1 av 3 besvarade")', () => {
    setup({ choice: null, questionsForB: QUESTIONS });
    show(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
    const btn = screen.getByRole('button', { name: 'Frågor 1 av 3 besvarade' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Frågor till kunden' })).toBeNull();
    // The panel is mounted but hidden until its button is pressed.
    expect(screen.getByText('Var sitter elcentralen?').closest('[hidden]')).toBeTruthy();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Var sitter elcentralen?').closest('[hidden]')).toBeNull();
    const region = screen.getByRole('region', { name: 'Frågor till kunden' });
    expect(within(region).getByText('Var sitter elcentralen?')).toBeTruthy();
    expect(within(region).getByText('Kunden: "fyra uttag"')).toBeTruthy();
  });

  it('flag off or uncovered channel: Hem stays unchanged (no CaseLabels, no CaseChoiceBox, won case excluded)', () => {
    for (const opts of [{ caseParts: [] }, { tables: false }, { caseParts: ['email'], channel: 'wa' as const }]) {
      setup({ ...opts, statusA: 'vunnen', readA: false, draftA: { text: 'Svar på vunnet' }, draftB: { text: 'Hej!' }, choice: 'vantar' });
      const snap = fx.store!.getSnapshot();
      expect(pendingDraftThreads(snap.threads, snap.drafts).map(t => t.id)).toEqual([B]);
      expect(unreadThreads(snap.threads)).toEqual([]);
      const out = show(<HemPage />);
      expect(screen.queryByText('Laddbox +1 till')).toBeNull();
      expect(screen.queryByText('Nytt jobb')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Lind' }));
      expect(screen.queryByRole('region', { name: CASE_TEXT.labels })).toBeNull();
      expect(screen.queryByRole('region', { name: CASE_TEXT.choiceRegion })).toBeNull();
      out.unmount();
    }
  });
});

describe('MobileThread and MobileInbox with CASES', () => {
  it('MobileInbox groups multi-case conversation into one row when CASES is on, and stays unchanged when off', () => {
    setup({ choice: null });
    const on = show(<MobileInbox />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(on.container.textContent).toContain('Laddbox +1 till');
    on.unmount();

    setup({ caseParts: [], choice: null });
    const off = show(<MobileInbox />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(off.container.textContent).not.toContain('+1 till');
  });

  it('MobileThread shows CaseLabels, chronological conversation messages with tags, CaseChoiceBox and loads history for all cases', async () => {
    setup({
      addOnB: true,
      choice: 'vantar',
      draftB: { text: '', warn: ['Kunden nämner ett nytt jobb: välj Lägg i samma offert, Eget ärende eller Fråga kunden.'], review: true },
    });
    const threadB = fx.store!.getSnapshot().threads.find(t => t.id === B)!;
    show(<MobileThread thread={threadB} />);

    // LAZY_INBOX: history opened for both cases in the conversation.
    expect(new Set(fx.openedHistory)).toEqual(new Set([A, B]));

    // Case labels at the top with quote nr, state, "Tillägg till #1002", and switching active case.
    const labels = within(screen.getByRole('region', { name: CASE_TEXT.labels }));
    expect(labels.getByRole('listitem', { name: 'Byte av elcentral #1002' }).textContent).toContain('Offert #1002');
    expect(labels.getByRole('listitem', { name: 'Laddbox' }).textContent).toContain('Tillägg till #1002');
    fireEvent.click(labels.getByRole('button', { name: 'Byte av elcentral' }));
    expect(fx.store!.getSnapshot().m).toMatchObject({ scr: 'thread', id: A });

    // Chronological messages across both cases with "Gäller: …" tags.
    const body = document.querySelector('.mobile-thread-body')!;
    const text = body.textContent ?? '';
    expect(text.indexOf('Kan ni byta elcentral')).toBeLessThan(text.indexOf('Här är offerten'));
    expect(text.indexOf('Här är offerten')).toBeLessThan(text.indexOf('också ha en laddbox'));
    expect(text).toContain('Gäller: Byte av elcentral #1002');
    expect(text).toContain('Gäller: Laddbox, Byte av elcentral #1002');
    expect(screen.getByText(`${CASE_TEXT.replyingTo}: Laddbox`)).toBeTruthy();

    // CaseChoiceBox visible and send button hidden while waiting on empty choice draft.
    const box = within(screen.getByRole('region', { name: CASE_TEXT.choiceRegion }));
    expect(screen.queryByRole('button', { name: /Godkänn och skicka/ })).toBeNull();
    fx.answer = { ok: true, action: 'samma', threadId: A } satisfies CaseActionResult;
    await act(async () => { fireEvent.click(box.getByRole('button', { name: CASE_TEXT.same })); });
    await waitFor(() => expect(fx.calls).toEqual([{ fn: 'chooseCaseFn', data: { threadId: B, choice: 'samma', channel: 'email' } }]));
    await waitFor(() => expect(fx.store!.getSnapshot().m).toMatchObject({ scr: 'thread', id: A }));
  });

  it('MobileThread shows WON_OPEN_TEXT for a won case without draft under CASES, and unchanged text with CASES off', () => {
    setup({ statusA: 'vunnen', statusB: 'ai', draftB: null, choice: null });
    const wonA = fx.store!.getSnapshot().threads.find(t => t.id === A)!;
    // Isolate a single won thread so conv.drafting is wonA (no newer customer msg on B).
    const store = fx.store!;
    act(() => {
      store.actions.update(s => {
        s.threads = [wonA];
        s.drafts = {};
      });
    });
    const on = show(<MobileThread thread={store.getSnapshot().threads[0]!} />);
    expect(on.container.textContent).toContain(WON_OPEN_TEXT);
    on.unmount();

    setup({ caseParts: [], statusA: 'vunnen', draftB: null, choice: null });
    const offA = fx.store!.getSnapshot().threads.find(t => t.id === A)!;
    const off = show(<MobileThread thread={offA} />);
    expect(off.container.textContent).not.toContain(WON_OPEN_TEXT);
    expect(off.container.textContent).toContain('Inget väntar på dig i den här tråden.');
    expect(screen.queryByRole('region', { name: CASE_TEXT.labels })).toBeNull();
    expect(screen.queryByRole('region', { name: CASE_TEXT.choiceRegion })).toBeNull();
    expect(screen.queryByText(/^Gäller:/)).toBeNull();
  });

  it('MobileThread renders unchanged when CASES is off (only own messages, no case labels or tags)', () => {
    setup({ caseParts: [], choice: 'vantar' });
    const threadB = fx.store!.getSnapshot().threads.find(t => t.id === B)!;
    show(<MobileThread thread={threadB} />);
    expect(screen.queryByRole('region', { name: CASE_TEXT.labels })).toBeNull();
    expect(screen.queryByRole('region', { name: CASE_TEXT.choiceRegion })).toBeNull();
    expect(document.querySelector('.mobile-thread-body')?.textContent).not.toContain('Kan ni byta elcentral');
    expect(document.querySelector('.mobile-thread-body')?.textContent).toContain('också ha en laddbox');
    expect(screen.getByRole('button', { name: /Godkänn och skicka/ })).toBeTruthy();
  });
});
