// Cases: the routing rules (supabase/functions/_shared/case-routing.ts), one row per rule of the decision table
// (#362: the signal picks the conversation, the classifier chooses among its cases, a message can concern several).
// Synthetic data only.
import { describe, expect, it } from 'vitest';
import {
  activeCompanyMessage, AI_CONFIDENCE, caseAnchor, type CaseAnswer, type CasePlan, casePlanWarnings, caseRouteWarning,
  type CaseRoute, type CaseSignals, CASE_UNPLACED_WARNING, classifierCases, companyQuestions, conversationCases,
  type CustomerCase, FALLBACK_CONFIDENCE, isShortReplyWithoutJobWords, type LatestCompanyMessage, planCase,
  questionTargetCases, quoteNumbersIn,
} from '../../supabase/functions/_shared/case-routing.ts';

const kase = (id: string, o: Partial<CustomerCase> = {}): CustomerCase =>
  ({ id, status: 'svar', quoteNrs: [], completed: false, lastActivity: '2026-12-01T09:00:00Z', kind: 'huvud', ...o });
// Cases without a recorded conversation (each a conversation of its own).
const OPEN = kase('open', { quoteNrs: ['1002'], lastActivity: '2026-12-10T09:00:00Z' });
const OPEN_OLD = kase('open-old', { quoteNrs: ['1001'], lastActivity: '2026-11-01T09:00:00Z' });
const WON = kase('won', { status: 'vunnen', quoteNrs: ['1003'] });
const DONE = kase('done', { status: 'vunnen', completed: true, quoteNrs: ['1004'] });
const LOST = kase('lost', { status: 'stangd', quoteNrs: ['1005'] });
const WON_ADDON = kase('won-addon', { status: 'vunnen', kind: 'tillagg', parentId: 'won', quoteNrs: ['1006'] });
const ALL = [OPEN, OPEN_OLD, WON, DONE, LOST, WON_ADDON];

// One conversation (one mail thread) with several cases; the key is the first case's id.
const inConv = (c: CustomerCase): CustomerCase => ({ ...c, conversation: 'k' });
const C_OPEN = inConv(kase('c-open', { quoteNrs: ['2001'], lastActivity: '2026-12-12T09:00:00Z' }));
const C_SENT = inConv(kase('c-sent', { status: 'skickad', quoteNrs: ['2002'], quoteOpen: true, lastActivity: '2026-12-11T09:00:00Z' }));
const C_WON = inConv(kase('c-won', { status: 'vunnen', quoteNrs: ['2003'], lastActivity: '2026-12-09T09:00:00Z' }));
const C_DONE = inConv(kase('c-done', { status: 'vunnen', completed: true, quoteNrs: ['2004'], lastActivity: '2026-12-01T09:00:00Z' }));
const OUTSIDE = kase('outside', { quoteNrs: ['2009'], lastActivity: '2026-12-13T09:00:00Z' });

const reply = (caseId: string, repliedToCompany = true): CaseSignals => ({ caseId, repliedToCompany });
const said = (caseId: string, relation: CaseAnswer['relation'], evidence: string[] = ['kundens ord'], separate = false): CaseAnswer =>
  ({ caseId, relation, separate, evidence });

type Expect = Partial<Record<keyof CaseRoute, unknown>> & { plan?: Partial<Record<keyof CasePlan, unknown>> };
type Row = [string, CaseSignals, CustomerCase[], CaseAnswer[] | null, Expect, { rejected?: number; conversations?: boolean }?];
const check = (plan: CasePlan, expected: Expect) => {
  const { plan: rest, ...route } = expected;
  for (const [key, value] of Object.entries(route)) expect(plan.route[key as keyof CaseRoute], key).toEqual(value);
  for (const [key, value] of Object.entries(rest ?? {})) expect(plan[key as keyof CasePlan], key).toEqual(value);
};

const decisionTable: Row[] = [
  // No quote sent.
  ['no quote sent, change: same case (new version)', reply('c-open'), [C_OPEN, C_WON], [said('c-open', 'andring')],
    { mode: 'join', target: 'c-open', routedBy: 'rule', confidence: 1, manualOnly: false, plan: { links: [], choiceParent: null } }],
  ['no quote sent, follow-up: stays', reply('c-open'), [C_OPEN, C_WON], [said('c-open', 'foljdfraga')],
    { mode: 'join', target: 'c-open', manualOnly: false }],
  ['no quote sent, new job: same case, a new version', reply('c-open'), [C_OPEN, C_WON], [said('new', 'ny_forfragan')],
    { mode: 'join', target: 'c-open', routedBy: 'rule', manualOnly: false, plan: { choiceParent: null } }],
  ['no quote sent, new job the customer calls separate: a new case in the same conversation', reply('c-open'), [C_OPEN, C_WON],
    [said('new', 'ny_forfragan', ['det är ett separat jobb'], true)],
    { mode: 'new', kind: 'huvud', target: null, routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, suggestMerge: undefined,
      plan: { conversationAnchor: 'c-open', choiceParent: null, links: [] } }],
  // Quote sent, not answered.
  ['quote sent and unanswered, new job: a new case in the conversation and the craftsman chooses', reply('c-sent'), [C_SENT, C_WON],
    [said('new', 'ny_forfragan')],
    { mode: 'new', kind: 'huvud', manualOnly: true, suggestMerge: undefined, plan: { conversationAnchor: 'c-sent', choiceParent: 'c-sent' } }],
  ['quote sent and unanswered, separate new job: also the choice', reply('c-sent'), [C_SENT], [said('new', 'ny_forfragan', ['separat'], true)],
    { mode: 'new', plan: { choiceParent: 'c-sent' } }],
  ['quote sent and unanswered, change: same case', reply('c-sent'), [C_SENT], [said('c-sent', 'andring')],
    { mode: 'join', target: 'c-sent', manualOnly: false, plan: { choiceParent: null } }],
  ['quote sent and unanswered, follow-up: stays', reply('c-sent'), [C_SENT], [said('c-sent', 'foljdfraga')],
    { mode: 'join', target: 'c-sent' }],
  // Won.
  ['won, follow-up: stays with keep_status, a person answers', reply('c-won'), [C_WON], [said('c-won', 'foljdfraga')],
    { mode: 'keep_status', target: 'c-won', routedBy: 'rule', confidence: 1, manualOnly: true }],
  ['won, change: an add-on linked to the won case, in the same conversation', reply('c-won'), [C_WON], [said('c-won', 'andring')],
    { mode: 'new', kind: 'tillagg', target: 'c-won', routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true,
      plan: { conversationAnchor: 'c-won', choiceParent: null } }],
  ['won, new job: a new case in the same conversation, never offered as merge', reply('c-won'), [C_WON, C_DONE], [said('new', 'ny_forfragan')],
    { mode: 'new', kind: 'huvud', target: null, suggestMerge: undefined, plan: { conversationAnchor: 'c-won', choiceParent: null } }],
  ['won add-on, change: the new add-on hangs on the won main case', reply('won-addon'), ALL, [said('won-addon', 'andring')],
    { mode: 'new', kind: 'tillagg', target: 'won' }],
  // Completed.
  ['completed: a new follow-up case linked to it, in the conversation', reply('c-done'), [C_DONE], null,
    { mode: 'new', kind: 'uppfoljning', target: 'c-done', routedBy: 'rule', confidence: 1, manualOnly: false, plan: { conversationAnchor: 'c-done' } }],
  ['completed case without a recorded conversation, whatever the classifier says: never receives', reply('done'), ALL, [said('done', 'foljdfraga')],
    { mode: 'new', kind: 'uppfoljning', target: 'done' }],
  ['a reply to a completed case\'s mail concerns an open case of the conversation: that case', reply('c-done'), [C_DONE, C_OPEN], [said('c-open', 'foljdfraga')],
    { mode: 'join', target: 'c-open', routedBy: 'ai', manualOnly: true }],
  ['closed: a new case', reply('lost'), ALL, null, { mode: 'new', kind: 'huvud', target: null, routedBy: 'rule' }],
  // No usable answer: as before, inside the conversation.
  ['won, no answer: stays with keep_status, uncertain', reply('c-won'), [C_WON], null,
    { mode: 'keep_status', target: 'c-won', routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true }],
  ['open, no answer: stays, never sent automatically', reply('c-open'), [C_OPEN], null,
    { mode: 'join', target: 'c-open', routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true, plan: { unplaced: false } }],
  ['open, every entry rejected: stays, uncertain, and a person is told', reply('c-open'), [C_OPEN], [],
    { mode: 'join', target: 'c-open', confidence: FALLBACK_CONFIDENCE, manualOnly: true, plan: { unplaced: true } }, { rejected: 1 }],
  ['an entry about a case outside the conversation is not usable', reply('c-open'), [C_OPEN, OUTSIDE], [said('outside', 'foljdfraga')],
    { mode: 'join', target: 'c-open', confidence: FALLBACK_CONFIDENCE, plan: { unplaced: true } }],
  ['new with another relation is not usable', reply('c-open'), [C_OPEN], [said('new', 'andring')],
    { mode: 'join', target: 'c-open', confidence: FALLBACK_CONFIDENCE, plan: { unplaced: true } }],
  // A message about several cases: stored in one, linked to the others with the customer's words.
  ['two cases: stored in the first, linked to the other', reply('c-open'), [C_OPEN, C_SENT],
    [said('c-open', 'foljdfraga', ['5 spotlights']), said('c-sent', 'foljdfraga', ['märke på laddbox'])],
    { mode: 'join', target: 'c-open', routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true,
      plan: { links: [{ caseId: 'c-sent', evidence: ['märke på laddbox'] }], joins: [], unplaced: false } }],
  ['the same case twice: one target with both excerpts', reply('c-open'), [C_OPEN],
    [said('c-open', 'foljdfraga', ['a']), said('c-open', 'andring', ['b'])],
    { mode: 'join', target: 'c-open', routedBy: 'rule', plan: { links: [] } }],
  ['a new separate job and an existing case: stored in the new case, linked to the existing one', reply('c-open'), [C_OPEN, C_WON],
    [said('c-won', 'foljdfraga', ['när kommer ni']), said('new', 'ny_forfragan', ['ett separat jobb'], true)],
    { mode: 'new', kind: 'huvud', plan: { links: [{ caseId: 'c-won', evidence: ['när kommer ni'] }], conversationAnchor: 'c-open' } }],
  ['a change and a follow-up on the same won case: the add-on, linked to the won case', reply('c-won'), [C_WON],
    [said('c-won', 'foljdfraga', ['när kommer ni']), said('c-won', 'andring', ['lägga till en diskmaskin'])],
    { mode: 'new', kind: 'tillagg', target: 'c-won', plan: { links: [{ caseId: 'c-won', evidence: ['när kommer ni'] }] } }],
  ['two different new cases: the first is made, the other is left to a person', reply('c-won'), [C_WON],
    [said('c-won', 'andring', ['diskmaskin']), said('new', 'ny_forfragan', ['carport'])],
    { mode: 'new', kind: 'tillagg', plan: { unplaced: true } }],
  ['two new jobs of the same kind: one new case with both excerpts', reply('c-won'), [C_WON],
    [said('new', 'ny_forfragan', ['carport']), said('new', 'ny_forfragan', ['altan'])],
    { mode: 'new', kind: 'huvud', plan: { unplaced: false, links: [] } }],
  // The WhatsApp chat: every case given belongs to the conversation; cases not yet recorded in it are joined first.
  ['chat: an open case and a won case without conversation rows, a message about both', { caseId: 'open', chat: true }, [OPEN, WON],
    [said('open', 'foljdfraga', ['x']), said('won', 'foljdfraga', ['y'])],
    { mode: 'join', target: 'open', basis: 'chat', plan: { conversationAnchor: 'open', joins: ['won'], links: [{ caseId: 'won', evidence: ['y'] }] } }],
  // Without docs/channels/case-conversations.sql: nothing is linked or joined, a new job is offered as merge (as before).
  ['SQL missing: a separate new job is offered as merge', reply('c-open'), [C_OPEN], [said('new', 'ny_forfragan', ['separat'], true)],
    { mode: 'new', suggestMerge: 'c-open', plan: { conversationAnchor: null, choiceParent: null } }, { conversations: false }],
  ['SQL missing: after a sent quote a new job is offered as merge, no choice', reply('c-sent'), [C_SENT], [said('new', 'ny_forfragan')],
    { mode: 'new', suggestMerge: 'c-sent', plan: { choiceParent: null } }, { conversations: false }],
  ['SQL missing: only the anchor is the conversation', reply('c-open'), [C_OPEN, C_SENT], [said('c-sent', 'foljdfraga')],
    { mode: 'join', target: 'c-open', confidence: FALLBACK_CONFIDENCE, plan: { links: [], unplaced: true } }, { conversations: false }],
  // A quote number in a new mail thread is a verified signal too.
  ['quote number of a won case, change: an add-on', { quoteNumbers: ['1003'] }, ALL, [said('won', 'andring')],
    { mode: 'new', kind: 'tillagg', target: 'won', basis: 'quote_number' }],
  ['quote number of an open case, follow-up: stays', { quoteNumbers: ['1002'] }, ALL, [said('open', 'foljdfraga')],
    { mode: 'join', target: 'open', basis: 'quote_number' }],
  ['the replied-to case wins over a quote number', { caseId: 'open', quoteNumbers: ['1003'] }, ALL, [said('open', 'foljdfraga')],
    { mode: 'join', target: 'open', basis: 'mail_thread' }],
];

const noSignal: Row[] = [
  ['no case at all: a new case', {}, [], null, { mode: 'new', kind: 'huvud', routedBy: 'rule', confidence: 1, manualOnly: false, basis: 'none' }],
  ['only won, completed and closed cases: a new case, no guess', {}, [WON, DONE, LOST], null,
    { mode: 'new', routedBy: 'rule', confidence: 1, manualOnly: false, suggestMerge: undefined }],
  ['a quote number that is not the customer\'s is no signal', { quoteNumbers: ['9999'] }, [WON], null, { mode: 'new', basis: 'none', suggestMerge: undefined }],
  ['a quote number of two cases is no signal', { quoteNumbers: ['1002', '1003'] }, [OPEN, WON], [said('open', 'foljdfraga')],
    { mode: 'new', suggestMerge: 'open', routedBy: 'ai', manualOnly: true, basis: 'none' }],
  ['the classifier points at an open case: new case, offered as merge, manual', {}, ALL, [said('open-old', 'andring')],
    { mode: 'new', kind: 'huvud', target: null, routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, suggestMerge: 'open-old',
      plan: { conversationAnchor: null, links: [] } }],
  ['the classifier points at a won case it was not shown: no guess', {}, ALL, [said('won', 'andring')],
    { mode: 'new', routedBy: 'rule', suggestMerge: 'open', confidence: FALLBACK_CONFIDENCE }],
  ['the classifier says new: a new case without suggestion, manual', {}, ALL, [said('new', 'ny_forfragan')],
    { mode: 'new', routedBy: 'ai', manualOnly: true, suggestMerge: undefined }],
  ['no answer with open cases: the latest open case offered as merge', {}, ALL, null,
    { mode: 'new', routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true, suggestMerge: 'open' }],
  ['a replied-to case outside the list is no signal', reply('elsewhere'), [WON], null, { mode: 'new', basis: 'none' }],
];

describe('case routing: every row of the decision table', () => {
  it.each(decisionTable)('%s', (_name, signals, cases, answers, expected, opts) => check(planCase(signals, cases, answers, opts ?? {}), expected));
});

describe('case routing without a signal: a conversation of its own, as before', () => {
  it.each(noSignal)('%s', (_name, signals, cases, answers, expected, opts) => check(planCase(signals, cases, answers, opts ?? {}), expected));

  it('never routes into a won case or offers one as merge without a verified signal', () => {
    for (const answer of [null, [said('won', 'andring')], [said('won', 'foljdfraga')], [said('new', 'ny_forfragan')]]) {
      const { route, links } = planCase({}, [WON, OPEN], answer);
      expect(route.mode).toBe('new');
      expect(route.target).toBeNull();
      expect(route.suggestMerge).not.toBe('won');
      expect(links).toEqual([]);
    }
  });

  it('a completed case never receives, from any signal', () => {
    for (const signals of [reply('done'), { quoteNumbers: ['1004'] }, reply('c-done')]) {
      for (const answer of [null, [said('done', 'foljdfraga')], [said('c-done', 'andring')], [said('new', 'ny_forfragan')]]) {
        const plan = planCase(signals, [...ALL, C_DONE], answer);
        expect(plan.route.mode).toBe('new');
        expect(plan.links.map(l => l.caseId)).not.toContain('c-done');
      }
    }
  });
});

describe('what the classifier is shown', () => {
  it.each(['en egen offert', 'samma offert'])('an answer choosing %s stays in the existing waiting job, even when classified as new', choice => {
    const waiting = { ...C_SENT, id: 'tree', choiceState: 'fraga' as const };
    const text = `Ca. 5 meter hög, två meter diameter.\nDen kan vi lägga i ${choice}.`;
    const plan = planCase(reply('c-open'), [C_OPEN, waiting], [said('new', 'ny_forfragan', [text], true)], {
      messageText: text, latestCompany: { text: 'Vill du lägga trädfällningen i samma offert eller en egen offert?', caseIds: ['tree'] },
    });
    expect(plan.route).toMatchObject({ mode: 'join', target: 'tree', manualOnly: true });
    expect(plan.choiceParent).toBeNull();
    expect(plan.links).toEqual([]);
    expect(plan.unplaced).toBe(true);
  });

  it('does not turn an unrelated new job into the pending quote choice', () => {
    const waiting = { ...C_SENT, choiceState: 'fraga' as const };
    const plan = planCase(reply('c-sent'), [waiting], [said('new', 'ny_forfragan', ['Vi vill också bygga en carport'], true)], {
      messageText: 'Vi vill också bygga en carport som en egen offert.',
      latestCompany: { text: 'Samma eller egen offert?', caseIds: ['c-sent'] },
    });
    expect(plan.route.mode).toBe('new');
  });

  it('does not discard a new request alongside an answer to the quote question', () => {
    const waiting = { ...C_SENT, choiceState: 'fraga' as const };
    const text = 'Den kan vi lägga i en egen offert.\nDessutom behöver vi en carport.';
    const plan = planCase(reply('c-sent'), [waiting], [said('new', 'ny_forfragan', [text], true)], {
      messageText: text, latestCompany: { text: 'Samma eller egen offert?', caseIds: ['c-sent'] },
    });
    expect(plan.route.mode).toBe('new');
  });

  it('keeps explicit unrelated work even when the last sentence resembles a choice answer', () => {
    const waiting = { ...C_SENT, choiceState: 'fraga' as const };
    const text = 'Vi behöver bygga en carport.\nDen kan vi lägga i en egen offert.';
    const plan = planCase(reply('c-sent'), [waiting], [said('new', 'ny_forfragan', [text], true)], {
      messageText: text, latestCompany: { text: 'Samma eller egen offert?', caseIds: ['c-sent'] },
    });
    expect(plan.route.mode).toBe('new');
  });

  it.each(['no waiting choice', 'two waiting choices', 'no company context', 'stale company context', 'SQL missing'])('does not infer a choice target with %s', variant => {
    const waiting = { ...C_SENT, choiceState: variant === 'no waiting choice' ? null : 'fraga' as const };
    const other = { ...C_OPEN, choiceState: variant === 'two waiting choices' ? 'fraga' as const : null };
    const plan = planCase(reply('c-sent'), [waiting, other], [said('new', 'ny_forfragan', ['egen offert'], true)], {
      messageText: 'Den kan vi lägga i en egen offert.', conversations: variant !== 'SQL missing',
      latestCompany: variant === 'no company context' ? null : { text: 'Samma eller egen offert?',
        caseIds: variant === 'two waiting choices' ? ['c-sent', 'c-open'] : ['c-sent'],
        ...(variant === 'stale company context' ? { sentAt: '2026-12-01T00:00:00Z' } : {}) },
    });
    expect(plan.route.mode).toBe('new');
  });

  it('with a signal every open or won case of the conversation, never only the anchor', () => {
    const conv = [C_OPEN, C_SENT, C_WON, C_DONE, OUTSIDE];
    expect(classifierCases(reply('c-won'), conv).map(c => c.id)).toEqual(['c-open', 'c-sent', 'c-won']);
    expect(classifierCases(reply('c-done'), conv).map(c => c.id)).toEqual(['c-open', 'c-sent', 'c-won']);
    expect(conversationCases(reply('c-won'), conv).map(c => c.id)).toEqual(['c-open', 'c-sent', 'c-won', 'c-done']);
  });
  it('a case without a recorded conversation is a conversation of its own', () => {
    expect(classifierCases(reply('won'), ALL).map(c => c.id)).toEqual(['won']);
    expect(classifierCases(reply('done'), ALL)).toEqual([]);
    expect(classifierCases(reply('lost'), ALL)).toEqual([]);
  });
  it('the chat is the conversation: every case given', () => {
    expect(classifierCases({ caseId: 'open', chat: true }, ALL).map(c => c.id)).toEqual(['open', 'won', 'won-addon', 'open-old']);
  });
  it('without the SQL only the anchor', () => {
    expect(classifierCases(reply('c-won'), [C_OPEN, C_WON], false).map(c => c.id)).toEqual(['c-won']);
  });
  it('without a signal the open cases, latest first, at most ten', () => {
    expect(classifierCases({}, ALL).map(c => c.id)).toEqual(['open', 'open-old']);
    const many = Array.from({ length: 14 }, (_, i) => kase(`c${i}`, { lastActivity: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z` }));
    expect(classifierCases({}, many)).toHaveLength(10);
    expect(classifierCases({}, many)[0]!.id).toBe('c13');
    expect(classifierCases({}, [WON, DONE, LOST])).toEqual([]);
  });
});

describe('quote numbers and anchors', () => {
  it.each([
    ['Gäller offert 1002', ['1002']],
    ['Angående #1002 och #1003', ['1002', '1003']],
    ['offerten nr. 1002', ['1002']],
    ['Offertnummer: 1002', ['1002']],
    ['Offert #1002, offert 1002 igen', ['1002']],
    ['offertnr 10025', ['10025']],
    ['Ring 0701234567 eller kom på 1002 Storgatan', []],
    ['Vi har 1002 kvadratmeter', []],
  ])('%s', (text, expected) => {
    expect(quoteNumbersIn(text)).toEqual(expected);
  });
  it('a number is matched exactly, never as a prefix', () => {
    expect(caseAnchor({ quoteNumbers: ['10025'] }, [OPEN])).toBeNull();
    expect(caseAnchor({ quoteNumbers: ['1002'] }, [OPEN])?.anchor.id).toBe('open');
  });
});

describe('the notices on the draft', () => {
  it('names the quote to check, and stays silent for a certain route', () => {
    const route = (s: CaseSignals, c: CustomerCase[], a: CaseAnswer[] | null) => planCase(s, c, a).route;
    expect(caseRouteWarning(route({}, ALL, [said('open-old', 'andring')]), ALL)).toBe('Gäller eventuellt #1001, kontrollera');
    expect(caseRouteWarning(route({}, [kase('x')], null), [kase('x')])).toBe('Gäller eventuellt ett tidigare ärende, kontrollera');
    expect(caseRouteWarning(route(reply('won'), ALL, [said('won', 'andring')]), ALL)).toBe('Sorterat som tillägg till #1003, kontrollera');
    expect(caseRouteWarning(route(reply('won'), ALL, null), ALL)).toBe('Gäller eventuellt en ändring av #1003, kontrollera');
    expect(caseRouteWarning(route(reply('won'), ALL, [said('won', 'foljdfraga')]), ALL)).toBeNull();
    expect(caseRouteWarning(route(reply('open'), ALL, [said('open', 'andring')]), ALL)).toBeNull();
    expect(caseRouteWarning(route({}, [], null), [])).toBeNull();
  });
  it('tells the craftsman when part of the message could not be placed', () => {
    expect(casePlanWarnings(planCase(reply('c-open'), [C_OPEN], [], { rejected: 2 }), [C_OPEN])).toEqual([CASE_UNPLACED_WARNING]);
    expect(casePlanWarnings(planCase(reply('c-open'), [C_OPEN], [said('c-open', 'andring')]), [C_OPEN])).toEqual([]);
  });
});

describe('short replies without job words: detection', () => {
  it.each([
    ['Ja, kör'],
    ['Okej'],
    ['Tack, det låter bra'],
    ['Låter bra!'],
    ['Japp'],
    ['Perfekt'],
    ['Absolut'],
    ['Ja tack'],
    ['Kör på!'],
    ['Nej, det behövs inte'],
    ['Ja, det har vi'],
    ['Tisdag passar bra'],
    ['👍'],
    ['Hej!\n\nJa, kör på!\n\nMvh\nAnna\n\n> Den 10 dec 2026 kl 10:00 skrev Firma AB:\n> Kan vi köra på måndag?'],
  ])('recognizes %j as a short reply without job words', (text) => {
    expect(isShortReplyWithoutJobWords(text)).toBe(true);
  });

  it.each([
    ['Ja, kör på laddboxen'],
    ['Okej för köket'],
    ['Ja, kör på offert #1002'],
    ['Kan ni också lägga till en diskmaskin?'],
    ['Vi vill ha två handfat i stället.'],
    ['5 spotlights i badrummet'],
    ['När kommer ni på måndag?'],
    ['Är det okej på måndag'],
    ['Okej, men ändra antalet uttag'],
    ['Hej!'],
    ['Okej!\nMvh Anna\nPS. Kan ni också byta elcentralen?'],
  ])('does not hijack %j as a short reply', (text) => {
    expect(isShortReplyWithoutJobWords(text)).toBe(false);
  });
});

describe('short replies follow the conversation\'s latest context', () => {
  const OLD_JOB = inConv(kase('old-job', { quoteNrs: ['3001'], job: 'Köksrenovering', lastActivity: '2026-12-01T09:00:00Z' }));
  const JOB_A = inConv(kase('job-a', { quoteNrs: ['3002'], job: 'Belysning i badrummet', lastActivity: '2026-12-10T09:00:00Z' }));
  const JOB_B = inConv(kase('job-b', { quoteNrs: ['3003'], job: 'Laddbox i garaget', lastActivity: '2026-12-12T09:00:00Z' }));
  const CONV = [OLD_JOB, JOB_A, JOB_B];

  it('1. short reply after company message about 1 job routes to that job, never an older job', () => {
    const latestCompany: LatestCompanyMessage = {
      text: 'Hej! Vi kan installera laddboxen på måndag. Låter det bra?',
      caseIds: ['job-b'],
      sentAt: '2026-12-12T10:00:00Z',
    };
    // Even if In-Reply-To anchored on the older job and the classifier wrongly picked the older job (or failed).
    for (const answers of [null, [], [said('old-job', 'foljdfraga', ['Ja, kör'])], [said('new', 'ny_forfragan', ['Ja, kör'])]]) {
      const plan = planCase(reply('old-job'), CONV, answers, { messageText: 'Ja, kör', latestCompany });
      expect(plan.route.mode).toBe('join');
      expect(plan.route.target).toBe('job-b');
      expect(plan.route.routedBy).toBe('rule');
      expect(plan.route.confidence).toBe(1);
      expect(plan.links).toEqual([]);
      expect(plan.unplaced).toBe(false);
    }
  });

  it('2. short reply after a joint company reply about 2 jobs routes to both jobs, never the older job', () => {
    const latestCompany: LatestCompanyMessage = {
      text: 'Hej! Vi skickar offerter för belysningen i badrummet och laddboxen i garaget på måndag.',
      caseIds: ['job-b', 'job-a'],
      sentAt: '2026-12-12T10:00:00Z',
    };
    // Even if classifier only picked 1 of them, picked the older job, or returned null (no question was asked!).
    for (const answers of [null, [said('job-b', 'foljdfraga', ['Tack, det låter bra'])], [said('old-job', 'foljdfraga', ['Tack, det låter bra'])]]) {
      const plan = planCase(reply('job-b'), CONV, answers, { messageText: 'Tack, det låter bra', latestCompany });
      expect(plan.route.mode).toBe('join');
      expect(plan.route.target).toBe('job-b');
      expect(plan.route.routedBy).toBe('rule');
      expect(plan.route.manualOnly).toBe(true);
      expect(plan.links).toEqual([{ caseId: 'job-a', evidence: ['Tack, det låter bra'] }]);
      expect(plan.unplaced).toBe(false);
    }
  });

  it('3. short reply answering a question about only 1 of 2 jobs in a joint reply routes only to that job', () => {
    const latestCompany: LatestCompanyMessage = {
      text: 'Vi återkommer med offert för belysningen. Gällande laddboxen i garaget, passar tisdag?',
      caseIds: ['job-a', 'job-b'],
      sentAt: '2026-12-12T10:00:00Z',
    };
    // Classifier identifies job-b inside the covered set:
    const viaAi = planCase(reply('job-a'), CONV, [said('job-b', 'foljdfraga', ['Ja, det passar'])], {
      messageText: 'Ja, det passar', latestCompany,
    });
    expect(viaAi.route.target).toBe('job-b');
    expect(viaAi.route.routedBy).toBe('ai');
    expect(viaAi.route.manualOnly).toBe(true);
    expect(viaAi.links).toEqual([]);

    // Pure code rule also catches it if the classifier fails or returns both:
    const viaCode = planCase(reply('job-a'), CONV, null, { messageText: 'Ja, det passar', latestCompany });
    expect(viaCode.route.target).toBe('job-b');
    expect(viaCode.route.routedBy).toBe('rule');
    expect(viaCode.links).toEqual([]);

    // Classifier narrows on a question that does not repeat the job word ("Har ni 3-fas?"):
    const implicitQ: LatestCompanyMessage = {
      text: 'Vi återkommer med offert för belysningen. Har ni 3-fas framdraget?',
      caseIds: ['job-a', 'job-b'],
      sentAt: '2026-12-12T10:00:00Z',
    };
    const viaImplicitAi = planCase(reply('job-a'), CONV, [said('job-b', 'foljdfraga', ['Ja, det har vi'])], {
      messageText: 'Ja, det har vi', latestCompany: implicitQ,
    });
    expect(viaImplicitAi.route.target).toBe('job-b');
    expect(viaImplicitAi.links).toEqual([]);
  });

  it('4. older job is never chosen after a newer job was discussed (including stale company reply or no company reply)', () => {
    // Stale company message from old-job before job-b was active: dropped by activeCompanyMessage.
    const staleCompany: LatestCompanyMessage = {
      text: 'Passar måndag för köket?',
      caseIds: ['old-job'],
      sentAt: '2026-12-01T10:00:00Z',
    };
    expect(activeCompanyMessage(staleCompany, CONV)).toBeNull();
    const withStale = planCase(reply('old-job'), CONV, [said('old-job', 'foljdfraga', ['Okej'])], {
      messageText: 'Okej', latestCompany: staleCompany,
    });
    expect(withStale.route.target).toBe('job-b');
    expect(withStale.links).toEqual([]);

    // No company message at all: still never picks old-job over job-b.
    const withNone = planCase(reply('old-job'), CONV, [said('old-job', 'foljdfraga', ['Okej'])], {
      messageText: 'Okej', latestCompany: null,
    });
    expect(withNone.route.target).toBe('job-b');
    expect(withNone.links).toEqual([]);
  });

  it('does not hijack messages that explicitly name an older job or lack a verified signal', () => {
    const latestCompany: LatestCompanyMessage = {
      text: 'Vi fixar laddboxen på måndag.',
      caseIds: ['job-b'],
      sentAt: '2026-12-12T10:00:00Z',
    };
    const explicit = planCase(reply('job-b'), CONV, [said('old-job', 'foljdfraga', ['köket'])], {
      messageText: 'Ja, kör på köket istället', latestCompany,
    });
    expect(explicit.route.target).toBe('old-job');

    const noSig = planCase({}, CONV, null, { messageText: 'Ja, kör', latestCompany });
    expect(noSig.route.mode).toBe('new');
  });

  it('short reply on a won case stays keep_status (never tillagg) and stays manualOnly', () => {
    const wonLatest = inConv(kase('won-new', { status: 'vunnen', quoteNrs: ['3010'], job: 'Laddbox', lastActivity: '2026-12-12T09:00:00Z' }));
    const latestCompany: LatestCompanyMessage = { text: 'Vi kommer måndag kl 8.', caseIds: ['won-new'], sentAt: '2026-12-12T10:00:00Z' };
    const plan = planCase(reply('won-new'), [OLD_JOB, wonLatest], [said('won-new', 'andring', ['Okej, perfekt'])], {
      messageText: 'Okej, perfekt', latestCompany,
    });
    expect(plan.route.mode).toBe('keep_status');
    expect(plan.route.target).toBe('won-new');
    expect(plan.route.manualOnly).toBe(true);
  });

  it('ignores generic invitations in companyQuestions and shared subject words in questionTargetCases', () => {
    expect(companyQuestions('Vi återkommer på måndag. Hör gärna av dig om du har några frågor!')).toEqual([]);
    expect(companyQuestions('Vi återkommer. Passar tisdag för laddboxen?')).toEqual(['Passar tisdag för laddboxen?']);
    const sharedA = inConv(kase('sa', { job: 'Re: Uttag och laddbox' }));
    const sharedB = inConv(kase('sb', { job: 'Uttag och laddbox' }));
    expect(questionTargetCases(['Passar tisdag för laddboxen?'], [sharedA, sharedB])).toEqual([]);
  });
});
