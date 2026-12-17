// Cases in one conversation (#362 step 5, flag CASES): the pure rules in src/lib/case-conversations.ts (grouping,
// titles, the conversation view, the menu's targets, refusal words) and the store's `case.conversation`, which is
// there only while CASES covers the channel and the conversation tables were read. Synthetic data only.
import { describe, expect, it } from 'vitest';
import type { Thread } from '@/data/inbox';
import {
  CASE_REFUSAL_TEXT,
  CASE_TEXT,
  WON_OPEN_TEXT,
  activeInList,
  borrowedDate,
  readBorrowedFacts,
  borrowedSource,
  caseActionMessage,
  caseRefusal,
  caseState,
  caseTargets,
  caseTitle,
  conversationCard,
  conversationEntries,
  conversationQuotes,
  noReplyInProgress,
  quoteTabs,
  replyElsewhere,
  conversationIndex,
  conversationOn,
  conversationTitle,
  conversationView,
  type CaseConversationsRead,
} from '@/lib/case-conversations';
import { caseIndex, type ThreadCase } from '@/lib/thread-cases';
import { emptyRealState, workspaceState } from '@/lib/real-store';

const conv = (id: string, extra: Partial<NonNullable<ThreadCase['conversation']>> = {}): ThreadCase => ({
  kind: 'huvud', parentId: null, relatedId: null, completedAt: null,
  conversation: { id, title: null, links: [], choice: null, borrowed: [], ...extra },
});

function thread(id: string, extra: Partial<Thread> = {}): Thread {
  return {
    id, name: 'Anna Lind', ini: 'AL', ch: 'email', chs: ['email'], time: '', place: '', addr: '—', phone: '—', email: 'anna@example.se',
    job: `Jobb ${id}`, status: 'ai', read: true, autopilot: false, waWin: false, msgs: [], asks: [], facts: [], why: '', att: [], events: [], q: null,
    customerId: 'k1', ...extra,
  };
}

const workspace = (parts: string[]) => ({ data: { features: { on: [], parts: { CASES: parts }, testCompany: false, testCompanies: true } } });

describe('titles and cards', () => {
  it('a case is titled by its interpretation, else threads.job (the mail subject at first)', () => {
    expect(caseTitle(thread('a', { job: 'Re: Fråga', case: conv('a', { title: 'Byte av elcentral' }) }))).toBe('Byte av elcentral');
    expect(caseTitle(thread('a', { job: 'Re: Fråga', case: conv('a') }))).toBe('Re: Fråga');
    expect(caseTitle(thread('a', { job: '', case: conv('a') }))).toBe('Nytt ärende');
  });

  it('one card per conversation: the waiting case leads, more cases show "+N till"', () => {
    const a = thread('a', { status: 'skickad', case: conv('a', { title: 'Elcentral' }) });
    const b = thread('b', { status: 'svar', job: 'Laddbox', case: conv('a') });
    const other = thread('c', { status: 'ai', job: 'Altanbelysning', case: conv('c') });
    const all = [a, b, other];
    const card = conversationCard(a, all, all)!;
    expect(card.lead.id).toBe('b');
    expect(card.title).toBe('Laddbox +1 till');
    expect(card.conversations).toBe(2);
    // Nothing waiting: the newest the list shows leads.
    const quiet = conversationCard(a, all, [a, { ...b, status: 'skickad' }, other])!;
    expect(quiet.lead.id).toBe('a');
    expect(quiet.title).toBe('Elcentral +1 till');
    expect(conversationTitle([a], a)).toBe('Elcentral');
  });

  it('without conversation data a card is today\'s and the overview lists the threads as they are', () => {
    const a = thread('a'), b = thread('b');
    expect(conversationCard(a, [a, b], [a, b])).toBeNull();
    const list = [a, b];
    expect(conversationEntries(list)).toEqual(list);
    expect(activeInList({ status: 'vunnen', read: false })).toBe(false);
    expect(activeInList({ status: 'svar', read: true })).toBe(true);
  });

  it('the overview has one entry per conversation, titled like its card', () => {
    const a = thread('a', { status: 'skickad', case: conv('a') });
    const b = thread('b', { status: 'svar', job: 'Laddbox', case: conv('a') });
    const c = thread('c', { case: conv('c') });
    const entries = conversationEntries([a, b, c]);
    expect(entries.map(t => [t.id, t.job])).toEqual([['b', 'Laddbox +1 till'], ['c', 'Jobb c']]);
  });

  it('the overview shows a conversation as won only when every case in it is won', () => {
    const won = thread('a', { status: 'vunnen', case: conv('a') });
    const sent = thread('b', { status: 'skickad', job: 'Laddbox', case: conv('a') });
    expect(conversationEntries([won, sent]).map(t => [t.id, t.status])).toEqual([['b', 'skickad']]);
    expect(conversationEntries([won, { ...sent, status: 'vunnen' }]).map(t => [t.id, t.status])).toEqual([['a', 'vunnen']]);
  });

  it('a won case with something unread stays in the active list (cases only)', () => {
    expect(activeInList({ status: 'vunnen', read: false, case: conv('a') })).toBe(true);
    expect(activeInList({ status: 'vunnen', read: true, case: conv('a') })).toBe(false);
  });
});

describe('the quote drawer in a conversation of several cases', () => {
  const q = (nr: string) => ({ nr, owners: 1, addOn: false, prisform: 'ungefar' as const, lines: [] });
  const a = thread('a', { job: 'Elcentral', q: q('1004'), case: conv('a', { title: 'Elcentral' }) });
  const b = thread('b', { job: 'Laddbox', q: q('1007'), case: conv('a', { title: 'Laddbox' }) });
  const c = thread('c', { job: 'Uttag', case: conv('a', { title: 'Uttag' }) });
  it('lists the cases with a quote, and nothing with fewer than two', () => {
    expect(quoteTabs({ cases: [a, b, c] }, 'b')).toEqual([{ id: 'a', label: 'Elcentral · #1004', current: false }, { id: 'b', label: 'Laddbox · #1007', current: true }]);
    expect(quoteTabs({ cases: [a, c] }, 'a')).toEqual([]);
    expect(quoteTabs(null, 'a')).toEqual([]);
  });
  it('only the case the reply is written for can attach its quote', () => {
    expect(replyElsewhere({ drafting: b }, 'a')?.id).toBe('b');
    expect(replyElsewhere({ drafting: b }, 'b')).toBeNull();
    expect(replyElsewhere(null, 'a')).toBeNull();
  });
});

describe('a conversation\'s quotes on its card and attaching after a sent reply', () => {
  const q = (nr: string) => ({ nr, owners: 1, addOn: false, prisform: 'ungefar' as const, lines: [] });
  const won = thread('a', { status: 'vunnen', q: q('1004'), case: conv('a') });
  const sent = thread('b', { status: 'skickad', q: q('1006'), case: conv('a'), msgs: [{ from: 'vv', time: '', text: 'Offert', quote: true }] });
  const draft = thread('c', { status: 'svar', q: q('1007'), case: conv('a') });
  it('lists every quote with its state, won ones to the right', () => {
    expect(conversationQuotes([won, sent, draft], sent).map(x => [x.nr, x.state])).toEqual([['1006', 'Skickad'], ['1007', 'Utkast'], ['1004', 'Vunnen']]);
    expect(conversationQuotes([won], won)).toEqual([]);
    expect(conversationQuotes([thread('x', { q: q('1') }), thread('y', { q: q('2') })], thread('x', { q: q('1') }))).toEqual([]);
  });
  it('a quote can start a reply only while no case has one in progress', () => {
    expect(noReplyInProgress({ cases: [won, sent] }, {})).toBe(true);
    expect(noReplyInProgress({ cases: [won, sent] }, { b: { text: '' } })).toBe(true);
    expect(noReplyInProgress({ cases: [won, sent] }, { b: { text: 'Hej' } })).toBe(false);
    expect(noReplyInProgress({ cases: [won, sent] }, { a: { text: '', manual: true } })).toBe(false);
    expect(noReplyInProgress(null, {})).toBe(false);
  });
});

describe('the conversation view', () => {
  const m = (id: string, from: string, at: string, text = id) => ({ id, from, ch: 'email', time: at, sentAt: at, text });
  const a = thread('a', { q: { nr: '1002', owners: 1, addOn: false, prisform: 'ungefar', lines: [] }, case: conv('a', { title: 'Elcentral', links: [{ messageId: 'm3', linkedBy: 'ai', evidence: ['När kan ni börja?'] }] }),
    msgs: [m('m1', 'kund', '2026-12-14T08:00:00Z'), m('m2', 'vv', '2026-12-14T09:00:00Z')] });
  const b = thread('b', { job: 'Laddbox', status: 'svar', case: conv('a', { choice: { state: 'vantar', parentId: 'a' } }),
    msgs: [m('m3', 'kund', '2026-12-14T10:00:00Z')] });

  it('merges every case\'s messages in time order; a customer message names its cases (stored case first)', () => {
    const view = conversationView([b, a], b)!;
    expect(view.cases.map(c => c.id)).toEqual(['a', 'b']);
    expect(view.messages.map(e => [e.message.id, e.thread.id, e.caseIds])).toEqual([
      ['m1', 'a', ['a']], ['m2', 'a', []], ['m3', 'b', ['b', 'a']],
    ]);
    expect(view.drafting.id).toBe('b');
  });

  it('the draft is the case of the newest customer message, unless only another case has one', () => {
    expect(conversationView([a, b], a, { b: { text: 'Hej' } })!.drafting.id).toBe('b');
    expect(conversationView([a, b], a, { a: { text: '', manual: true } })!.drafting.id).toBe('a');
  });

  it('is null without conversation data (today\'s view)', () => {
    expect(conversationView([thread('x')], thread('x'))).toBeNull();
  });

  it('the menu moves or links only to other cases that are not completed', () => {
    const done = thread('c', { case: { ...conv('a'), completedAt: '2026-12-14T12:00:00Z' }, msgs: [] });
    const view = conversationView([a, b, done], a)!;
    const m3 = view.messages.find(e => e.message.id === 'm3')!;
    const t = caseTargets(view, m3);
    expect(t.move.map(c => c.id)).toEqual(['a']);
    expect(t.linkOn).toEqual([]);
    expect(t.linkOff.map(c => c.id)).toEqual(['a']);
    const m1 = caseTargets(view, view.messages.find(e => e.message.id === 'm1')!);
    expect(m1.move.map(c => c.id)).toEqual(['b']);
    expect(m1.linkOn.map(c => c.id)).toEqual(['b']);
  });

  it('states: Pågår, Vunnen, Avslutad', () => {
    expect(caseState(thread('a'))).toBe('Pågår');
    expect(caseState(thread('a', { status: 'vunnen' }))).toBe('Vunnen');
    expect(caseState(thread('a', { status: 'vunnen', case: { ...conv('a'), completedAt: '2026-12-14T12:00:00Z' } }))).toBe('Avslutad');
  });
});

describe('flag and data', () => {
  const read: CaseConversationsRead = {
    conversations: [{ thread_id: 'b', conversation_id: 'a' }],
    links: [{ message_id: 'm3', thread_id: 'a', evidence: ['x'], linked_by: 'ai' }, { message_id: 'm9', thread_id: 'a', evidence: [], linked_by: 'okänd' }],
    choices: [{ thread_id: 'b', parent_thread_id: 'a', state: 'vantar' }],
    titles: [{ id: 'a', job_title: ' Elcentral ' }, { id: 'b', job_title: null }],
  };

  it('reads rows into each case: key, title, links and choice', () => {
    const of = conversationIndex(read)!;
    expect(of('b')).toEqual({ id: 'a', title: null, links: [], choice: { state: 'vantar', parentId: 'a' }, borrowed: [] });
    expect(of('a')).toEqual({ id: 'a', title: 'Elcentral', links: [{ messageId: 'm3', linkedBy: 'ai', evidence: ['x'] }], choice: null, borrowed: [] });
    expect(of('z').id).toBe('z');
    expect(conversationIndex(null)).toBeNull();
  });

  it('a thread gets a conversation only for a covered channel and only when the tables were read', () => {
    const on = caseIndex({ cases: [], caseChannels: ['email'], caseConversations: read })!;
    expect(on.of('b', 'email')?.conversation?.id).toBe('a');
    expect(on.of('b', 'wa')).toBeUndefined();
    expect(caseIndex({ cases: [], caseChannels: ['email'], caseConversations: null })!.of('b', 'email')?.conversation).toBeUndefined();
    expect(caseIndex({ cases: null, caseChannels: ['email'], caseConversations: read })).toBeNull();
  });

  it('the browser view needs the flag part for the thread\'s channel', () => {
    const t = thread('a', { case: conv('a') });
    expect(conversationOn(workspace(['email']), t)).toBe(true);
    expect(conversationOn(workspace([]), t)).toBe(false);
    expect(conversationOn(workspace(['email']), { ...t, ch: 'wa' })).toBe(false);
    expect(conversationOn(workspace(['whatsapp']), { ...t, ch: 'wa' })).toBe(true);
    expect(conversationOn(workspace(['email']), thread('a'))).toBe(false);
  });

  it('the store gives no thread a case while the flag is off', () => {
    const data = {
      platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB' }, profile: null,
      threads: [{ id: 'a', company_id: 'c1', customer_id: 'k1', channel: 'email', status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: null, last_message_at: '2026-12-14T08:00:00Z', created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
      customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '', address: '', place: '' }],
      messages: [], quotes: [], drafts: [], moments: [], audit: [], channels: [],
      cases: null, caseChannels: [], caseConversations: null,
    };
    const off = workspaceState(data as never, emptyRealState());
    expect(off.threads[0]?.case).toBeUndefined();
    const on = workspaceState({ ...data, cases: [], caseChannels: ['email'], caseConversations: read } as never, emptyRealState());
    expect(on.threads[0]?.case?.conversation?.title).toBe('Elcentral');
  });
});

describe('facts borrowed from an earlier case (interpretation.borrowed_facts)', () => {
  const fact = (extra: Record<string, unknown> = {}) => ({
    id: 'b1', kind: 'installation', scope: 'plats', needed: false, text: 'Elcentral av märket Hager', source: 'hämtat', origin: 'arende',
    thread_id: 'old', quote_nr: '1004', source_address: 'Storgatan 1', source_place: 'Villa', place_key: 'storgatan 1',
    source_date: '2026-01-10T10:00:00Z', state: 'galler', confirmed_by: null, evidence: null, ...extra,
  });

  it('reads step 3\'s shape, drops malformed entries and never shows a contradicted fact', () => {
    expect(readBorrowedFacts([fact(), fact({ id: 'b2', state: 'motsagd' }), fact({ id: 'b3', source: 'gissat' }), fact({ id: 'b4', text: '' }),
      fact({ id: 'b5', quote_nr: 1004 }), 'x', null, fact({ id: 'b6', state: 'kontrollera', origin: 'kundkort', thread_id: null, quote_nr: null, source_date: null })]))
      .toEqual([
        { id: 'b1', text: 'Elcentral av märket Hager', threadId: 'old', quoteNr: '1004', origin: 'arende', date: '2026-01-10T10:00:00Z' },
        { id: 'b6', text: 'Elcentral av märket Hager', threadId: null, quoteNr: null, origin: 'kundkort', date: null },
      ]);
    for (const value of [undefined, null, {}, 'b1', 3]) expect(readBorrowedFacts(value)).toEqual([]);
  });

  it('names its source and date', () => {
    const [f] = readBorrowedFacts([fact()]);
    const old = thread('old', { job: 'Uttag och laddbox' });
    expect(borrowedSource(f!, [old])).toBe('från #1004 Uttag och laddbox');
    expect(borrowedSource(f!, [])).toBe('från #1004');
    expect(borrowedSource({ ...f!, quoteNr: null }, [old])).toBe('från Uttag och laddbox');
    expect(borrowedSource({ ...f!, origin: 'kundkort' }, [old])).toBe('från kundkortet');
    expect(borrowedDate(f!)).toBe('10 jan 2026');
    expect(borrowedDate({ date: null })).toBeNull();
  });
});

describe('words', () => {
  it('maps database refusals, AI busy before Busy', () => {
    expect(caseRefusal({ message: 'Has quotes' })).toBe('has_quotes');
    expect(caseRefusal({ message: 'AI busy' })).toBe('ai_busy');
    expect(caseRefusal({ message: 'Busy' })).toBe('busy');
    expect(caseRefusal({ message: 'Case completed' })).toBe('completed');
    expect(caseRefusal({ message: 'Not same conversation' })).toBe('other_conversation');
    expect(caseRefusal({ message: 'Nothing to split' })).toBe('nothing_left');
    expect(caseRefusal({ message: 'Already chosen' })).toBe('already');
    expect(caseRefusal({ message: 'Not allowed' })).toBe('not_found');
    expect(caseRefusal({ code: 'PGRST202', message: 'x' })).toBe('missing');
    expect(caseRefusal({ message: 'boom' })).toBe('failed');
    expect(caseActionMessage({ ok: false, reason: 'has_quotes' })).toBe(CASE_REFUSAL_TEXT.has_quotes);
    expect(caseActionMessage({ ok: true, action: 'samma', threadId: 'a' })).toBe('Jobbet ligger nu i samma offert.');
  });

  it('every text is Swedish without an en dash and never says "kanske"', () => {
    const texts = [
      ...Object.values(CASE_REFUSAL_TEXT), WON_OPEN_TEXT,
      ...Object.values(CASE_TEXT).map(v => (typeof v === 'function' ? v('Laddbox') : v)),
      ...(['move', 'link_on', 'link_off', 'new_case', 'samma', 'eget', 'fraga'] as const).map(action => caseActionMessage({ ok: true, action, threadId: null })),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/–/);
      expect(text.toLowerCase()).not.toContain('kanske');
    }
    expect(CASE_TEXT.choiceTitle('Laddbox')).toBe('Kunden nämner ett nytt jobb: Laddbox');
    expect(WON_OPEN_TEXT).toBe('Vunnet. Frågor stannar här, ändringar blir tillägg.');
  });
});
