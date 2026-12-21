// The box "Frågor till kunden" (QUESTION_LIST, parts email and whatsapp): shown above the draft only with the flag's
// part on for the thread's channel and a stored list with questions; collapsed by default with a summary, expanded
// with each question's status, the customer's quoted answer and the craftsman notices. Read-only: no draft write, no
// AI job, nothing sent. loadWorkspace reads the lists only while the flag is on for a channel here.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import type { RealMutation } from '@/lib/real.schemas';
import type { QuestionList } from '../../supabase/functions/_shared/question-list';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  interpretation: null as unknown,
  readError: false,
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
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (fx.readError ? { data: null, error: { message: 'boom' } } : { data: { interpretation: fx.interpretation }, error: null }) }) }) }) },
}));
import { Composer } from '@/components/estim/composer';
import { MobileThread } from '@/components/estim/mobile-thread';
import { QuestionListBox } from '@/components/estim/question-list-box';
import {
  CLICK_SLOP, QUESTION_STATUS_TEXT, plainClickCloses, questionListFor, questionListShortSummary, questionListSummary, questionNotices, questionRows,
} from '@/lib/question-list-box';
import { QUESTION_LIST_COLUMNS, readQuestionLists } from '@/lib/question-list.server';
import { mergeThreadHistory } from '@/lib/thread-history';

afterEach(() => { cleanup(); fx.data = null; fx.store = null; fx.interpretation = null; fx.readError = false; clearThreadInterpretationCache(); });

const TID = '33333333-3333-4333-8333-333333333333';
const DRAFT_TEXT = 'Hej Anna, tack för bilderna. Hur stor är hallen?';
const q = (id: string, text: string, status: QuestionList['items'][number]['status'], extra: Partial<QuestionList['items'][number]> = {}) =>
  ({ id, text, status, asked: status === 'oppen' ? 0 : 1, asked_at: status === 'oppen' ? null : '2026-12-14T08:30:00Z', evidence: null, likely: false, ...extra });
const LIST: QuestionList = {
  items: [
    q('q1', 'Hur många rum gäller det?', 'besvarad', { evidence: 'tre rum och ett kök' }),
    q('q2', 'Vilket år byggdes huset?', 'vet_inte', { evidence: 'det vet jag tyvärr inte' }),
    q('q3', 'Hur stor är hallen?', 'stalld', { likely: true, evidence: 'ungefär 8 kvm' }),
    q('q4', 'Finns det jordfelsbrytare?', 'obesvarad', { asked: 2 }),
    q('q5', 'Vill ni ha dimmer?', 'oppen'),
  ],
};

type SnapOpts = { parts?: Record<string, string[]> | null; channel?: string; lists?: Record<string, unknown> | null };
function snapshot({ parts = { QUESTION_LIST: ['email'] }, channel = 'email', lists = { [TID]: LIST } }: SnapOpts = {}) {
  return {
    platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 }, profile: null,
    threads: [{ id: TID, company_id: 'c1', customer_id: 'k1', channel, status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: null, last_message_at: '2026-12-14T08:00:00Z', created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '070', address: '', place: '' }],
    messages: [],
    quotes: [],
    drafts: [{ thread_id: TID, company_id: 'c1', text: DRAFT_TEXT, variant: 'std', channel: channel === 'wa' ? 'wa' : 'email', attachments: [], edited: false, warnings: [], needs_review: false, document_ids: null, created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    moments: [], audit: [], channels: [],
    portalChoices: null,
    questionLists: lists,
    features: parts ? { on: [], parts, testCompany: false, testCompanies: true } : undefined,
  };
}

function setup(opts: SnapOpts = {}) {
  const store = createRealStore();
  const write = vi.fn(async (_input: RealMutation) => ({ id: null }));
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

function Live({ mobile = false }: { mobile?: boolean }) {
  const state = useSyncExternalStore(fx.store!.subscribe, fx.store!.getSnapshot);
  const thread = state.threads[0];
  if (!thread) return null;
  return mobile ? <MobileThread thread={thread} /> : <Composer thread={thread} />;
}

const box = () => screen.queryByRole('region', { name: 'Frågor till kunden' });
const toggle = () => within(box()!).getByRole('button', { name: /^Frågor till kunden:/ });

describe('when the box is shown', () => {
  const ws = (parts: Record<string, string[]> | null, lists: Record<string, unknown> | null = { t1: LIST }) =>
    ({ data: { features: parts ? { on: [], parts, testCompany: false, testCompanies: true } : undefined, questionLists: lists } });

  it('needs the flag part for the thread\'s channel ("wa" is WhatsApp)', () => {
    expect(questionListFor(ws({ QUESTION_LIST: ['email'] }), { id: 't1', ch: 'email' })?.items).toHaveLength(5);
    expect(questionListFor(ws({ QUESTION_LIST: ['whatsapp'] }), { id: 't1', ch: 'wa' })?.items).toHaveLength(5);
    expect(questionListFor(ws(null), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws({}), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws({ QUESTION_LIST: ['whatsapp'] }), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws({ QUESTION_LIST: ['email'] }), { id: 't1', ch: 'wa' })).toBeNull();
    expect(questionListFor(ws({ QUESTION_LIST: ['email', 'whatsapp'] }), { id: 't1', ch: 'form' })).toBeNull();
    expect(questionListFor(ws({ QUESTIONS_FIRST: ['email'] }), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(null, { id: 't1', ch: 'email' })).toBeNull();
  });

  it('needs a stored list with questions for that conversation', () => {
    const on = { QUESTION_LIST: ['email'] };
    expect(questionListFor(ws(on, null), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws(on, {}), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws(on, { t1: { items: [] } }), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws(on, { t1: { items: [{ id: 'q1', text: '  ' }] } }), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws(on, { t1: 'nonsense' }), { id: 't1', ch: 'email' })).toBeNull();
    expect(questionListFor(ws(on), { id: 't2', ch: 'email' })).toBeNull();
  });
});

describe('statuses, summary and notices', () => {
  it('names every status in Swedish', () => {
    expect(QUESTION_STATUS_TEXT).toEqual({ oppen: 'Ej ställd', stalld: 'Ställd', besvarad: 'Besvarad', uppskattat: 'Uppskattat', vet_inte: 'Kunden vet inte', obesvarad: 'Obesvarad' });
  });

  it('shows an estimate as answered: "Uppskattat" with the customer\'s words and a notice of its own', () => {
    const ESTIMATED: QuestionList = { items: [
      q('q1', 'Hur många uttag gäller det?', 'uppskattat', { asked: 2, evidence: 'kanske 5 eller 6' }),
      q('q2', 'Vilket märke?', 'besvarad', { evidence: 'Schneider' }),
    ] };
    expect(questionListSummary(ESTIMATED)).toBe('Frågor till kunden: 1 besvarad, 1 uppskattad');
    expect(questionListSummary({ items: [q('a', 'A?', 'uppskattat'), q('b', 'B?', 'uppskattat')] })).toBe('Frågor till kunden: 2 uppskattade');
    expect(questionRows(ESTIMATED).map(r => [r.statusText, r.answer, r.likely])).toEqual([
      ['Uppskattat', 'kanske 5 eller 6', null],
      ['Besvarad', 'Schneider', null],
    ]);
    expect(questionNotices(ESTIMATED)).toEqual(['Kunden har angett en uppskattning: Hur många uttag gäller det? ("kanske 5 eller 6")']);
  });

  it('closes the open box only on a plain click: no selected text, and the pointer where it went down', () => {
    expect(plainClickCloses(null, { x: 0, y: 0 }, '')).toBe(true);
    expect(plainClickCloses(null, { x: 0, y: 0 }, undefined)).toBe(true);
    expect(plainClickCloses({ x: 10, y: 10 }, { x: 10 + CLICK_SLOP, y: 10 + CLICK_SLOP }, '   ')).toBe(true);
    expect(plainClickCloses({ x: 10, y: 10 }, { x: 10 + CLICK_SLOP + 1, y: 10 }, '')).toBe(false);
    expect(plainClickCloses({ x: 10, y: 10 }, { x: 10, y: 10 + CLICK_SLOP + 1 }, '')).toBe(false);
    expect(plainClickCloses({ x: 10, y: 10 }, { x: 90, y: 12 }, '')).toBe(false);
    expect(plainClickCloses(null, { x: 0, y: 0 }, 'markerad text')).toBe(false);
  });

  it('summarises the list in one line', () => {
    expect(questionListSummary(LIST)).toBe('Frågor till kunden: 1 besvarad, 1 väntar, 1 ej ställd, 1 vet kunden inte, 1 obesvarad');
    expect(questionListSummary({ items: [q('a', 'A?', 'besvarad'), q('b', 'B?', 'besvarad'), q('c', 'C?', 'stalld')] })).toBe('Frågor till kunden: 2 besvarade, 1 väntar');
    expect(questionListSummary({ items: [q('a', 'A?', 'oppen'), q('b', 'B?', 'oppen'), q('c', 'C?', 'obesvarad'), q('d', 'D?', 'obesvarad')] })).toBe('Frågor till kunden: 2 ej ställda, 2 obesvarade');
  });

  it('gives a short single-line summary for Hem ("2 frågor öppna", "1 fråga öppen", "Alla frågor besvarade")', () => {
    expect(questionListShortSummary(LIST)).toBe('2 frågor öppna');
    expect(questionListShortSummary({ items: [q('a', 'A?', 'besvarad'), q('b', 'B?', 'stalld')] })).toBe('1 fråga öppen');
    expect(questionListShortSummary({ items: [q('a', 'A?', 'besvarad'), q('b', 'B?', 'besvarad')] })).toBe('Alla frågor besvarade');
    expect(questionListShortSummary({ items: [q('a', 'A?', 'besvarad'), q('b', 'B?', 'vet_inte')] })).toBe('1 fråga utan svar');
    expect(questionListShortSummary({ items: [q('a', 'A?', 'obesvarad'), q('b', 'B?', 'vet_inte')] })).toBe('2 frågor utan svar');
  });

  it('quotes the customer only for an answer or "vet inte", and shows a likely answer apart', () => {
    expect(questionRows(LIST).map(r => [r.statusText, r.answer, r.likely])).toEqual([
      ['Besvarad', 'tre rum och ett kök', null],
      ['Kunden vet inte', 'det vet jag tyvärr inte', null],
      ['Ställd', null, 'ungefär 8 kvm'],
      ['Obesvarad', null, null],
      ['Ej ställd', null, null],
    ]);
  });

  it('gives the craftsman notices from the shared module', () => {
    expect(questionNotices(LIST)).toEqual([
      'Kunden vet inte: Vilket år byggdes huset?',
      'Kunden har inte svarat på: Finns det jordfelsbrytare? (frågat 2 gånger)',
    ]);
  });

  it('uses no en dash and never "kanske" in its texts', () => {
    for (const file of ['src/lib/question-list-box.ts', 'src/components/estim/question-list-box.tsx']) {
      const src = readFileSync(file, 'utf8');
      expect(src).not.toContain('–');
      expect(src.toLowerCase()).not.toContain('kanske');
    }
  });
});

describe('the box above the draft', () => {
  it('is not there with the flag off, for a channel the flag does not cover, or without questions', () => {
    for (const opts of [{ parts: null }, { parts: { QUESTION_LIST: ['whatsapp'] } }, { lists: null }, { lists: {} }, { lists: { [TID]: { items: [] } } }] satisfies SnapOpts[]) {
      setup(opts);
      render(<Live />);
      expect(box()).toBeNull();
      expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(DRAFT_TEXT);
      cleanup();
    }
  });

  it('is collapsed by default with the summary, above the untouched draft', () => {
    setup();
    const view = render(<Live />);
    expect(box()).toBeTruthy();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toContain('Frågor till kunden: 1 besvarad, 1 väntar, 1 ej ställd, 1 vet kunden inte, 1 obesvarad');
    expect(within(box()!).queryByText('Hur många rum gäller det?')).toBeNull();
    const textarea = screen.getByLabelText('AI-förslag till svar');
    expect(box()!.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(view.container.querySelector('.cmp-b')?.contains(box())).toBe(true);
  });

  it('expands to each question with its status, the quoted answer and the notices, and collapses again', () => {
    setup();
    render(<Live />);
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    const items = within(box()!).getAllByRole('listitem').filter(li => li.classList.contains('question-list-item'));
    expect(items.map(li => li.querySelector('.question-list-status')?.textContent)).toEqual(['Besvarad', 'Kunden vet inte', 'Ställd', 'Obesvarad', 'Ej ställd']);
    expect(items[0]!.textContent).toContain('Hur många rum gäller det?');
    expect(items[0]!.textContent).toContain('Kunden: "tre rum och ett kök"');
    expect(items[2]!.textContent).toContain('Troligt svar, bekräftas i nästa svar: "ungefär 8 kvm"');
    expect(items[3]!.textContent).not.toContain('Kunden:');
    const notices = within(box()!).getByRole('list', { name: 'Att veta inför offerten' });
    expect(notices.textContent).toContain('Kunden vet inte: Vilket år byggdes huset?');
    expect(notices.textContent).toContain('Kunden har inte svarat på: Finns det jordfelsbrytare? (frågat 2 gånger)');
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(within(box()!).queryByText('Hur många rum gäller det?')).toBeNull();
  });

  it('renders an estimated question with its status and the customer\'s words, and the estimate as a notice', () => {
    setup({ lists: { [TID]: { items: [q('q1', 'Hur många uttag gäller det?', 'uppskattat', { asked: 2, evidence: 'kanske 5 eller 6' })] } } });
    render(<Live />);
    fireEvent.click(toggle());
    const items = within(box()!).getAllByRole('listitem').filter(li => li.classList.contains('question-list-item'));
    expect(items).toHaveLength(1);
    expect(items[0]!.querySelector('.question-list-status')?.textContent).toBe('Uppskattat');
    expect(items[0]!.textContent).toContain('Kunden: "kanske 5 eller 6"');
    expect(items[0]!.textContent).not.toContain('Troligt svar');
    expect(within(box()!).getByRole('list', { name: 'Att veta inför offerten' }).textContent)
      .toContain('Kunden har angett en uppskattning: Hur många uttag gäller det? ("kanske 5 eller 6")');
    expect(toggle().textContent).toContain('Frågor till kunden: 1 uppskattad');
  });

  it('closes the open box on a plain click anywhere in it; the header still toggles once per click', () => {
    setup();
    render(<Live />);
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(box()!).getByText('Hur många rum gäller det?'));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(within(box()!).queryByText('Hur många rum gäller det?')).toBeNull();
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('stays open when the pointer moved before the click, as when text is selected', () => {
    setup();
    render(<Live />);
    fireEvent.click(toggle());
    const question = within(box()!).getByText('Hur många rum gäller det?');
    const press = (x: number, y: number) => fireEvent(question, new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
    press(10, 10);
    fireEvent.click(question, { clientX: 90, clientY: 12 });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    // A few pixels of jitter is still a plain click.
    press(10, 10);
    fireEvent.click(question, { clientX: 12, clientY: 13 });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the review warning in plain Swedish, one line each, with "Se över utkastet." for a draft that needs review', () => {
    const { store } = setup();
    const base = snapshot();
    const data = { ...base, drafts: [{ ...base.drafts[0]!, warnings: ['Åtaganderegel: ange underlaget för varje tid, datum eller åtagande i commitments', 'Dokumentvalet är inte tillåtet'], needs_review: true }] };
    store.hydrate(data as never);
    fx.data = data;
    render(<Live />);
    const box = screen.getByText(/Se över utkastet\./).closest('.flag')!;
    expect(box.textContent).toBe('Se över tider och dagar i utkastet. Kontrollera även andra löften mot konversationen, så att inget felaktigt utlovas.Ett dokument som AI:n valde kunde inte bifogas.Se över utkastet.');
    expect(box.querySelectorAll('.cmp-warn-line')).toHaveLength(2);
    expect(box.querySelector('.cmp-warn-note')?.textContent).toBe('Se över utkastet.');
    // The rules' own texts stay in the saved draft and are never shown.
    expect(screen.queryByText(/Åtagenderegel|Dokumentvalet/)).toBeNull();
    expect(screen.queryByText(/Ändra texten innan du skickar/)).toBeNull();
  });

  it('never writes the draft, starts an AI job or sends', () => {
    const { store, write, reload, ai } = setup();
    render(<Live />);
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(write).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(ai.interpret).not.toHaveBeenCalled();
    expect(ai.write).not.toHaveBeenCalled();
    expect(store.getSnapshot().drafts[TID]?.text).toBe(DRAFT_TEXT);
    expect(store.getSnapshot().drafts[TID]?.edited).toBeFalsy();
    expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(DRAFT_TEXT);
  });

  it('shows for a WhatsApp thread with the WhatsApp part, also in the phone view', () => {
    setup({ channel: 'wa', parts: { QUESTION_LIST: ['whatsapp'] } });
    render(<Live mobile />);
    expect(box()?.classList.contains('question-list-compact')).toBe(true);
    fireEvent.click(toggle());
    expect(within(box()!).getByText('Vill ni ha dimmer?')).toBeTruthy();
  });

  it('starts collapsed again in another conversation', () => {
    setup();
    const thread = fx.store!.getSnapshot().threads[0]!;
    const view = render(<QuestionListBox thread={thread} />);
    fireEvent.click(toggle());
    fx.data = { ...fx.data!, questionLists: { [TID]: LIST, other: LIST } };
    view.rerender(<QuestionListBox thread={{ ...thread, id: 'other' }} />);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('renders a short expandable row on Hem when short is set', () => {
    setup();
    const thread = fx.store!.getSnapshot().threads[0]!;
    render(<QuestionListBox thread={thread} short />);
    const btn = within(box()!).getByRole('button', { name: '2 frågor öppna' });
    expect(box()?.classList.contains('question-list-short')).toBe(true);
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(within(box()!).queryByText('Hur många rum gäller det?')).toBeNull();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(within(box()!).getByText('Hur många rum gäller det?')).toBeTruthy();
  });

  it('is mounted once above the draft in the inbox and the phone view, and once in the new look\'s button row (also Hem\'s)', () => {
    const mounts: Record<string, string> = {
      'src/components/estim/composer.tsx': '{real&&<PersonDraftBox thread={t} />}{real&&<QuestionListBox thread={t} />}',
      'src/components/estim/mobile-thread.tsx': '{real&&<QuestionListBox thread={rt} compact />}',
      'src/components/estim/draft-tools.tsx': 'content: <QuestionListBox thread={thread} defaultOpen />',
    };
    for (const [file, mount] of Object.entries(mounts)) {
      const src = readFileSync(file, 'utf8');
      expect(src.split('<QuestionListBox').length - 1).toBe(1);
      expect(src).toContain(mount);
    }
    // Hem shows the questions only through the button row.
    const hem = readFileSync('src/components/estim/v2/hem-page.tsx', 'utf8');
    expect(hem).not.toContain('<QuestionListBox');
    expect(hem).toContain('<DraftTools thread={rt}');
  });
});

describe('the workspace read', () => {
  const untouchable = new Proxy({}, { get: () => { throw new Error('no read while the flag is off'); } });

  it('reads nothing without a channel', async () => {
    expect(await readQuestionLists(untouchable, 'c1', [])).toBeNull();
  });

  it('reads only the question list (never the raw interpretation) and keeps lists with questions in the covered channels', async () => {
    const calls: unknown[][] = [];
    const rows = [
      { id: 't1', channel: 'email', question_list: LIST },
      { id: 't2', channel: 'wa', question_list: LIST },
      { id: 't3', channel: 'email', question_list: { items: [] } },
      { id: 't4', channel: 'form', question_list: LIST },
      { id: 't5', channel: 'email', question_list: 'broken' },
    ];
    const db = { from: (table: string) => { calls.push(['from', table]); return {
      select: (cols: string) => { calls.push(['select', cols]); return {
        eq: (c: string, v: string) => { calls.push(['eq', c, v]); return {
          not: async (c2: string, op: string, v2: null) => { calls.push(['not', c2, op, v2]); return { data: rows, error: null }; },
        }; },
      }; },
    }; } };
    const lists = await readQuestionLists(db, 'c1', ['email']);
    expect(Object.keys(lists ?? {})).toEqual(['t1']);
    expect(lists?.['t1']?.items.map(i => i.status)).toEqual(['besvarad', 'vet_inte', 'stalld', 'obesvarad', 'oppen']);
    expect(calls).toEqual([['from', 'threads'], ['select', QUESTION_LIST_COLUMNS], ['eq', 'company_id', 'c1'], ['not', 'interpretation->question_list', 'is', null]]);
    expect(QUESTION_LIST_COLUMNS).toBe('id,channel,question_list:interpretation->question_list');
    expect(Object.keys((await readQuestionLists(db, 'c1', ['email', 'whatsapp'])) ?? {})).toEqual(['t1', 't2']);
  });

  it('hides the box when the read fails', async () => {
    const failing = (result: unknown) => ({ from: () => ({ select: () => ({ eq: () => ({ not: async () => result }) }) }) });
    expect(await readQuestionLists(failing({ data: null, error: { code: '500' } }), 'c1', ['email'])).toBeNull();
    expect(await readQuestionLists({ from: () => { throw new Error('down'); } }, 'c1', ['email'])).toBeNull();
  });

  it('loadWorkspace reads the lists only while the flag is on for a channel here', () => {
    const src = readFileSync('src/lib/real.functions.ts', 'utf8');
    expect(src).toContain('const channels = viewChannels(view, "QUESTION_LIST");');
    expect(src).toContain('return channels.length ? readQuestionLists(db, cid, channels) : null;');
    expect(src.match(/questionLists: null as QuestionLists \| null/g)).toHaveLength(1);
    expect(src).not.toMatch(/WORKSPACE_THREAD_COLUMNS[^;]*interpretation/);
  });

  it('keeps the lists when the lazy inbox merges a conversation\'s history', () => {
    const data = { ...snapshot(), lazy: true } as never;
    const merged = mergeThreadHistory(data, new Map([[TID, { messages: [], quotes: [], audit: [] }]]) as never);
    expect((merged as { questionLists?: unknown }).questionLists).toEqual({ [TID]: LIST });
  });
});

// QUESTION_CONTROL (plan item 9): the craftsman closes questions and chooses the next reply.
import { PRICE_ANYWAY_LINE, askAgainList, questionListBlock, readQuestionList, replyPlan, updateQuestionList } from '../../supabase/functions/_shared/question-list';
import { allQuestionsClosed, questionControlOn, questionOpen, quoteSent } from '@/lib/question-list-box';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';

describe('QUESTION_CONTROL rules', () => {
  const msgs = [
    { from: 'kund', text: 'Hej, vad kostar det?', time: '2026-12-14T08:00:00Z' },
    { from: 'ai', text: 'Finns det jordfelsbrytare?', time: '2026-12-14T08:30:00Z' },
    { from: 'kund', text: 'Vi vill ha det klart i mars.', time: '2026-12-14T09:00:00Z' },
  ];
  const personList = { items: [
    q('q1', 'Finns det jordfelsbrytare?', 'besvarad', { by: 'person', evidence: 'Ja, från 2015' }),
    q('q2', 'Vill ni ha dimmer?', 'besvarad', { by: 'person', removed: true }),
    q('q3', 'Hur stor är hallen?', 'oppen'),
  ] } as QuestionList;

  it('is a test-mode flag per channel', () => {
    expect(FEATURE_FLAGS.QUESTION_CONTROL.parts).toEqual(['email', 'whatsapp']);
  });

  it('keeps a person\'s choice when the list is read and updated: the model can never reopen or re-add it', () => {
    const stored = JSON.parse(JSON.stringify(personList));
    const next = updateQuestionList(stored, ['Vill ni ha dimmer?', 'Finns det jordfelsbrytare?'], [{ question_id: 'q1', status: 'vet_inte', evidence: 'klart i mars' }], msgs);
    expect(next.items).toHaveLength(3);
    expect(next.items[0]).toMatchObject({ status: 'besvarad', by: 'person', evidence: 'Ja, från 2015' });
    expect(next.items[1]).toMatchObject({ status: 'besvarad', by: 'person', removed: true });
    expect(readQuestionList({ items: [{ id: 'q1', text: 'X?', by: 'modell', removed: 'ja' }] }).items[0]).not.toHaveProperty('by');
  });

  it('tells the AI the person\'s own answer and never asks a closed or removed question', () => {
    const block = questionListBlock(personList, msgs);
    expect(block).toContain('hantverkaren har själv svarat: "Ja, från 2015"');
    expect(block).toContain('Vill ni ha dimmer? (hantverkaren har tagit bort frågan)');
    expect(replyPlan(personList, msgs).ask.map(x => x.id)).toEqual(['q3']);
  });

  it('"Fråga kunden igen" may ask a question settled as unanswered once more; "Skicka offerten ändå" asks nothing', () => {
    const settled = { items: [q('q4', 'Finns det jordfelsbrytare?', 'obesvarad', { asked: 2, asked_at: '2026-12-14T08:30:00Z' })] } as QuestionList;
    expect(replyPlan(settled, msgs).remind).toEqual([]);
    expect(replyPlan(askAgainList(settled), msgs).remind.map(x => x.id)).toEqual(['q4']);
    expect(askAgainList(personList)).toEqual(personList);
    expect(PRICE_ANYWAY_LINE).toContain('Ställ inga prisavgörande följdfrågor');
  });

  it('knows which questions are open, when all are closed and when the quote was sent', () => {
    expect((['oppen', 'stalld', 'obesvarad', 'vet_inte'] as const).every(questionOpen)).toBe(true);
    expect(questionOpen('besvarad') || questionOpen('uppskattat')).toBe(false);
    expect(allQuestionsClosed(personList)).toBe(false);
    expect(allQuestionsClosed({ items: personList.items.slice(0, 2) })).toBe(true);
    expect(quoteSent([{ from: 'kund' }, { from: 'vv', quote: true }])).toBe(true);
    expect(quoteSent([{ from: 'kund', quote: true }, { from: 'vv' }])).toBe(false);
    expect(questionControlOn({ data: { features: { on: [], parts: { QUESTION_CONTROL: ['email'] }, testCompany: true, testCompanies: true } } }, { ch: 'email' })).toBe(true);
    expect(questionControlOn({ data: { features: { on: [], parts: { QUESTION_CONTROL: ['email'] }, testCompany: true, testCompanies: true } } }, { ch: 'wa' })).toBe(false);
  });

  it('hides a removed question from the box', () => {
    const ws = { data: { features: { on: [], parts: { QUESTION_LIST: ['email'] }, testCompany: true, testCompanies: true }, questionLists: { [TID]: personList } } };
    expect(questionListFor(ws, { id: TID, ch: 'email' })?.items.map(x => x.id)).toEqual(['q1', 'q3']);
  });
});

const control = vi.hoisted(() => ({ edit: vi.fn(async (_: unknown) => ({ ok: true })) }));
vi.mock('@/lib/question-control.functions', () => ({ editQuestion: (input: unknown) => control.edit(input) }));

describe('QUESTION_CONTROL in the box', () => {
  // The customer wrote after the questions were asked, so the server would remind (IP-H: the plan reads sent times).
  const thread = { id: TID, ch: 'email', msgs: [{ from: 'kund', text: 'Hej', time: '09:00', sentAt: '2026-12-14T09:00:00Z' }] } as never;
  const ws = (parts: Record<string, string[]>) => ({ features: { on: [], parts, testCompany: true, testCompanies: true }, questionLists: { [TID]: LIST } });
  // The box reads the draft from the store (IP-H): a store with no draft and no threads.
  const SNAP = { drafts: {}, threads: [] };
  const fakeStore = (extra: Record<string, unknown> = {}) => ({ subscribe: () => () => {}, getSnapshot: () => SNAP, actions: {}, ...extra }) as unknown as typeof fx.store;
  beforeEach(() => { fx.store = fakeStore(); });

  it('is read-only while the flag is off for the channel', () => {
    fx.data = ws({ QUESTION_LIST: ['email'], QUESTION_CONTROL: ['whatsapp'] });
    render(<QuestionListBox thread={thread} />);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.queryByRole('button', { name: /Markera som besvarad/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fråga kunden igen' })).toBeNull();
  });

  it('offers the three buttons on open questions only, and saves the choice without closing the box', async () => {
    fx.data = ws({ QUESTION_LIST: ['email'], QUESTION_CONTROL: ['email'] });
    render(<QuestionListBox thread={thread} />);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    // IP-H: "Kunden vet inte" is the customer's answer under QUESTION_CONTROL, as on the server: no row actions.
    expect(screen.getAllByRole('button', { name: /Markera som besvarad/ })).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Markera som besvarad: Hur många rum gäller det?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Fråga kunden igen' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ge pris utan svaren' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ta bort frågan: Vill ni ha dimmer?' }));
    await vi.waitFor(() => expect(control.edit).toHaveBeenCalledWith({ data: { threadId: TID, channel: 'email', questionId: 'q5', action: 'remove' } }));
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Skriv svaret själv: Hur stor är hallen?' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Skriv svaret själv: Hur stor är hallen?' }));
    fireEvent.change(screen.getByLabelText('Svar på: Hur stor är hallen?'), { target: { value: ' 8 kvm ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Spara svar' }));
    await vi.waitFor(() => expect(control.edit).toHaveBeenLastCalledWith({ data: { threadId: TID, channel: 'email', questionId: 'q3', action: 'answer', answer: '8 kvm' } }));
    expect(screen.getByRole('button', { expanded: true })).toBeTruthy();
  });

  it('keeps embedded questions accessible after either next-reply action', () => {
    const reply = vi.fn();
    fx.data = { ...ws({ QUESTION_LIST: ['email'], QUESTION_CONTROL: ['email'] }), realStore: undefined };
    // The existing workspace mock reads realStore from fx.store.
    fx.store = fakeStore({ questionReply: reply });
    render(<QuestionListBox thread={thread} defaultOpen />);
    fireEvent.click(screen.getByRole('button', { name: 'Fråga kunden igen' }));
    expect(reply).toHaveBeenCalledWith(TID, 'ask');
    expect(screen.getByText('Hur många rum gäller det?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ge pris utan svaren' }));
    expect(reply).toHaveBeenCalledWith(TID, 'price');
    expect(screen.getByRole('button', { name: 'Fråga kunden igen' })).toBeTruthy();
  });

  it('is gone once the quote was sent', () => {
    fx.data = ws({ QUESTION_LIST: ['email'], QUESTION_CONTROL: ['email'] });
    const { container } = render(<QuestionListBox thread={{ id: TID, ch: 'email', msgs: [{ from: 'vv', text: 'Offert', time: '09:00', quote: true }] } as never} />);
    expect(container.firstChild).toBeNull();
  });
});

// IP-H (IR 2, IR 3): the next-reply buttons say what they do, and why when they cannot be used.
import { QUESTION_CONTROL_TEXT, answeredCount, askButton, askEligible, priceButton, questionOpenFor, questionRoundOpen } from '@/lib/question-list-box';
import { clearThreadInterpretationCache } from '@/components/estim/thread-interpretation';
import { DraftTools } from '@/components/estim/draft-tools';

describe('IP-H: next-reply buttons (pure rules)', () => {
  const asked = '2026-12-14T08:30:00Z';
  const before = { from: 'kund', text: 'Hej', sentAt: '2026-12-14T08:00:00Z' };
  const after = { from: 'kund', text: 'Jag återkommer', sentAt: '2026-12-14T09:00:00Z' };
  const ok = { busy: false, aiAllowed: true };
  const one = (status: QuestionList['items'][number]['status'], extra: Partial<QuestionList['items'][number]> = {}): QuestionList => ({ items: [q('q1', 'Hur stor är hallen?', status, extra)] });

  it('reminds a question settled as unanswered, or one asked that the customer wrote after', () => {
    expect(askEligible(one('obesvarad', { asked: 2 }), [before, after], '').remind.map(x => x.id)).toEqual(['q1']);
    expect(askEligible(one('stalld', { asked_at: asked }), [before], '').remind).toEqual([]);
    expect(askEligible(one('stalld', { asked_at: asked }), [before, after], '').remind.map(x => x.id)).toEqual(['q1']);
    expect(askButton(one('stalld', { asked_at: asked }), [before, after], '', ok)).toEqual({ label: 'Fråga kunden igen', enabled: true, reason: null });
  });

  it('says why when the customer has not written since the question was asked', () => {
    expect(askButton(one('stalld', { asked_at: asked }), [before], '', ok)).toEqual({ label: 'Fråga kunden igen', enabled: false, reason: QUESTION_CONTROL_TEXT.whyNoReply });
  });

  it('asks a never-asked question for the first time, unless it already stands in the draft', () => {
    expect(askButton(one('oppen'), [before], 'Hej! Tack för bilderna.', ok)).toEqual({ label: 'Ställ frågorna i svaret', enabled: true, reason: null });
    expect(askButton(one('oppen'), [before], 'Hej! Hur stor är hallen?', ok)).toEqual({ label: 'Fråga kunden igen', enabled: false, reason: QUESTION_CONTROL_TEXT.whyInDraft });
  });

  it('follows the server plan: with more than three open questions only the planned three count', () => {
    const four: QuestionList = { items: [
      q('q1', 'Hur stor är hallen?', 'oppen'), q('q2', 'Vilket år byggdes huset?', 'oppen'),
      q('q3', 'Finns det jordfelsbrytare?', 'oppen'), q('q4', 'Vill ni ha dimmer i köket?', 'oppen'),
    ] };
    // The draft already asks the three the server would plan: the fourth waits for the next reply.
    const asksThree = 'Hej! Hur stor är hallen? Vilket år byggdes huset? Finns det jordfelsbrytare?';
    expect(askButton(four, [before], asksThree, ok)).toEqual({ label: 'Fråga kunden igen', enabled: false, reason: QUESTION_CONTROL_TEXT.whyInDraft });
    expect(askButton(four, [before], 'Hej! Hur stor är hallen? Vilket år byggdes huset?', ok)).toEqual({ label: 'Ställ frågorna i svaret', enabled: true, reason: null });
  });

  it('never counts "Kunden vet inte" or an estimate as something to ask', () => {
    for (const status of ['vet_inte', 'uppskattat', 'besvarad'] as const) {
      expect(askButton(one(status, { evidence: 'ungefär 8' }), [before, after], '', ok)).toEqual({ label: 'Fråga kunden igen', enabled: false, reason: QUESTION_CONTROL_TEXT.whyNothing });
    }
  });

  it('is disabled with a reason while the AI works or the company wrote last', () => {
    expect(askButton(one('obesvarad'), [before], '', { busy: true, aiAllowed: true }).reason).toBe('AI arbetar, vänta.');
    expect(askButton(one('obesvarad'), [before], '', { busy: false, aiAllowed: false }).reason).toBe('Kunden har inte svarat ännu.');
  });

  it('labels the price button by readiness and waits only during the first read', () => {
    const p = { ...ok, caseChoice: null, priceFirst: false };
    expect(priceButton({ ...p, priceMissing: true })).toEqual({ label: 'Ange pris nu', enabled: true, reason: null });
    expect(priceButton({ ...p, priceMissing: false })).toEqual({ label: 'Ge pris utan svaren', enabled: true, reason: null });
    expect(priceButton({ ...p, priceMissing: null })).toEqual({ label: 'Ge pris utan svaren', enabled: false, reason: null });
    expect(priceButton({ ...p, busy: true, priceMissing: false }).reason).toBe('AI arbetar, vänta.');
  });

  it('waits with its reason while the drafting case\'s new-job choice holds the price, as the server does', () => {
    const p = { ...ok, priceFirst: false, priceMissing: false };
    expect(priceButton({ ...p, caseChoice: 'fraga' })).toEqual({ label: 'Ge pris utan svaren', enabled: false, reason: QUESTION_CONTROL_TEXT.whyChoiceAsked });
    expect(priceButton({ ...p, caseChoice: 'vantar' })).toEqual({ label: 'Ge pris utan svaren', enabled: false, reason: QUESTION_CONTROL_TEXT.whyChoiceWaits });
    // PRICE_BEFORE_NEW_JOB: a missing price comes before the choice (priceBeforeChoice).
    expect(priceButton({ ...p, caseChoice: 'vantar', priceFirst: true, priceMissing: true })).toEqual({ label: 'Ange pris nu', enabled: true, reason: null });
    expect(priceButton({ ...p, caseChoice: 'vantar', priceFirst: true, priceMissing: false }).enabled).toBe(false);
    expect(priceButton({ ...p, caseChoice: 'fraga', priceFirst: true, priceMissing: true }).enabled).toBe(false);
  });

  it('one rule for open under QUESTION_CONTROL: "Kunden vet inte" is answered; without it, today\'s rule', () => {
    expect(questionOpenFor('vet_inte', true)).toBe(false);
    expect(questionOpenFor('obesvarad', true)).toBe(true);
    expect(questionOpenFor('vet_inte', false)).toBe(true);
    expect(answeredCount(LIST, false)).toBe(1);
    expect(answeredCount(LIST, true)).toBe(2);
    const done: QuestionList = { items: LIST.items.slice(0, 2) };
    expect(allQuestionsClosed(done, true)).toBe(true);
    expect(allQuestionsClosed(done)).toBe(false);
    expect(questionRoundOpen({ items: [q('q4', 'Finns det jordfelsbrytare?', 'obesvarad')] }, true)).toBe(false);
    expect(questionRoundOpen({ items: [q('q2', 'Vilket år?', 'vet_inte')] }, false)).toBe(true);
  });
});

describe('IP-H: next-reply buttons in the box', () => {
  const SNAP = { drafts: {}, threads: [] };
  const thread = { id: TID, ch: 'email', msgs: [{ from: 'kund', text: 'Hej', time: '08:00' }] } as never;
  const parts = { QUESTION_LIST: ['email'], QUESTION_CONTROL: ['email'] };
  beforeEach(() => { fx.store = { subscribe: () => () => {}, getSnapshot: () => SNAP, actions: {} } as unknown as typeof fx.store; });

  it('says "Ange pris nu" when the price box covers the channel and a job item has no price', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: null, quantity: 1, unit: 'st' }] };
    fx.data = { features: { on: [], parts, testCompany: true, testCompanies: true }, questionLists: { [TID]: LIST }, priceGapChannels: ['email'] };
    render(<QuestionListBox thread={thread} defaultOpen />);
    expect((await screen.findByRole('button', { name: 'Ange pris nu' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says "Ge pris utan svaren" when every item has a price', async () => {
    fx.interpretation = { items: [{ moment_name: 'Laddbox', moment_id: 'm1', quantity: 1, unit: 'st' }] };
    fx.data = { features: { on: [], parts, testCompany: true, testCompanies: true }, questionLists: { [TID]: LIST }, priceGapChannels: ['email'] };
    render(<QuestionListBox thread={thread} defaultOpen />);
    const button = screen.getByRole('button', { name: 'Ge pris utan svaren' }) as HTMLButtonElement;
    // Disabled without a reason only while the first read runs.
    expect(button.disabled).toBe(true);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });

  it('a failed read leaves the price button usable', async () => {
    fx.readError = true;
    fx.data = { features: { on: [], parts, testCompany: true, testCompanies: true }, questionLists: { [TID]: LIST }, priceGapChannels: ['email'] };
    render(<QuestionListBox thread={thread} defaultOpen />);
    const button = screen.getByRole('button', { name: 'Ge pris utan svaren' }) as HTMLButtonElement;
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });

  it('disables both buttons with the reason when the company wrote last', () => {
    fx.data = { features: { on: [], parts, testCompany: true, testCompanies: true }, questionLists: { [TID]: LIST } };
    render(<QuestionListBox thread={{ id: TID, ch: 'email', msgs: [{ from: 'kund', text: 'Hej', sentAt: '2026-12-14T09:00:00Z' }, { from: 'vv', text: 'Hur stor är hallen?', sentAt: '2026-12-14T09:30:00Z' }] } as never} defaultOpen />);
    expect((screen.getByRole('button', { name: 'Fråga kunden igen' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Ge pris utan svaren' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText('Kunden har inte svarat ännu.')).toHaveLength(2);
  });

  it('the counter and the box agree: "Kunden vet inte" is answered and has no row actions', () => {
    fx.data = { features: { on: [], parts, testCompany: true, testCompanies: true }, questionLists: { [TID]: LIST } };
    render(<DraftTools thread={thread} />);
    expect(screen.getByLabelText('2 av 5 besvarade')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Frågor/ }));
    expect(screen.getByRole('button', { name: 'Markera som besvarad: Finns det jordfelsbrytare?' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Markera som besvarad: Vilket år byggdes huset?' })).toBeNull();
  });

  it('says "Alla frågor besvarade" when only answers and "Kunden vet inte" remain', () => {
    fx.data = { features: { on: [], parts, testCompany: true, testCompanies: true }, questionLists: { [TID]: { items: LIST.items.slice(0, 2) } } };
    render(<QuestionListBox thread={thread} />);
    expect(screen.getByText('Alla frågor besvarade')).toBeTruthy();
  });
});
