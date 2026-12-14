// Cases, step 9: the routing rules (supabase/functions/_shared/case-routing.ts), one row per rule. Synthetic data only.
import { describe, expect, it } from 'vitest';
import {
  AI_CONFIDENCE, caseAnchor, caseRouteWarning, classifierCases, type ClassifierAnswer, type CaseRoute, type CaseSignals,
  type CustomerCase, FALLBACK_CONFIDENCE, quoteNumbersIn, routeCase,
} from '../../supabase/functions/_shared/case-routing.ts';

const kase = (id: string, o: Partial<CustomerCase> = {}): CustomerCase =>
  ({ id, status: 'svar', quoteNrs: [], completed: false, lastActivity: '2026-12-01T09:00:00Z', kind: 'huvud', ...o });
const OPEN = kase('open', { quoteNrs: ['1002'], lastActivity: '2026-12-10T09:00:00Z' });
const OPEN_OLD = kase('open-old', { quoteNrs: ['1001'], lastActivity: '2026-11-01T09:00:00Z' });
const WON = kase('won', { status: 'vunnen', quoteNrs: ['1003'] });
const DONE = kase('done', { status: 'vunnen', completed: true, quoteNrs: ['1004'] });
const LOST = kase('lost', { status: 'stangd', quoteNrs: ['1005'] });
const WON_ADDON = kase('won-addon', { status: 'vunnen', kind: 'tillagg', parentId: 'won', quoteNrs: ['1006'] });
const ALL = [OPEN, OPEN_OLD, WON, DONE, LOST, WON_ADDON];

const reply = (caseId: string, repliedToCompany = true): CaseSignals => ({ caseId, repliedToCompany });
const said = (caseId: string, relation: ClassifierAnswer['relation']): ClassifierAnswer => ({ caseId, relation });

// Expected fields of the route; undefined means the field is absent.
type Row = [string, CaseSignals, CustomerCase[], ClassifierAnswer | null, Partial<Record<keyof CaseRoute, unknown>>];
const rows: Row[] = [
  // A verified signal (same mail thread or a reply to the company) points at a case.
  ['completed case: a new follow-up case linked to it', reply('done'), ALL, null,
    { mode: 'new', kind: 'uppfoljning', target: 'done', routedBy: 'rule', confidence: 1, manualOnly: false }],
  ['completed case, whatever the classifier says: never receives', reply('done'), ALL, said('done', 'foljdfraga'),
    { mode: 'new', kind: 'uppfoljning', target: 'done' }],
  ['closed case: a new case', reply('lost'), ALL, null, { mode: 'new', kind: 'huvud', target: null, routedBy: 'rule' }],
  ['won case, follow-up question: stays with keep_status, a person answers', reply('won'), ALL, said('won', 'foljdfraga'),
    { mode: 'keep_status', target: 'won', routedBy: 'rule', confidence: 1, manualOnly: true }],
  ['won case, change: a new add-on linked to the won case', reply('won'), ALL, said('won', 'andring'),
    { mode: 'new', kind: 'tillagg', target: 'won', routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true }],
  ['won add-on, change: the new add-on hangs on the won main case', reply('won-addon'), ALL, said('won-addon', 'andring'),
    { mode: 'new', kind: 'tillagg', target: 'won' }],
  ['won case, new job: a new case, never offered as merge', reply('won'), ALL, said('new', 'ny_forfragan'),
    { mode: 'new', kind: 'huvud', target: null, routedBy: 'ai', manualOnly: true, suggestMerge: undefined }],
  ['won case, no classifier answer: stays with keep_status, uncertain', reply('won'), ALL, null,
    { mode: 'keep_status', target: 'won', routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true }],
  ['open case, follow-up question: stays', reply('open', false), ALL, said('open', 'foljdfraga'),
    { mode: 'join', target: 'open', routedBy: 'rule', confidence: 1, manualOnly: false, basis: 'mail_thread' }],
  ['open case, change: stays (the interpretation makes a new version)', reply('open'), ALL, said('open', 'andring'),
    { mode: 'join', target: 'open', confidence: 1, manualOnly: false, basis: 'reply_to_company' }],
  ['open case, new job: a new case with the open case offered as merge', reply('open'), ALL, said('new', 'ny_forfragan'),
    { mode: 'new', kind: 'huvud', routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, suggestMerge: 'open' }],
  ['open case, no classifier answer: stays, never sent automatically', reply('open'), ALL, null,
    { mode: 'join', target: 'open', routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true }],
  ['an answer about a case the classifier was not shown counts as none', reply('open'), ALL, said('open-old', 'foljdfraga'),
    { mode: 'join', target: 'open', confidence: FALLBACK_CONFIDENCE, manualOnly: true }],
  // A quote number in the text that belongs to exactly one of the customer's cases is a verified signal too.
  ['quote number of a won case, change: an add-on', { quoteNumbers: ['1003'] }, ALL, said('won', 'andring'),
    { mode: 'new', kind: 'tillagg', target: 'won', basis: 'quote_number' }],
  ['quote number of an open case, follow-up: stays', { quoteNumbers: ['1002'] }, ALL, said('open', 'foljdfraga'),
    { mode: 'join', target: 'open', basis: 'quote_number' }],
  ['quote number of a completed case: a follow-up case', { quoteNumbers: ['1004'] }, ALL, null,
    { mode: 'new', kind: 'uppfoljning', target: 'done', basis: 'quote_number' }],
  ['the replied-to case wins over a quote number', { caseId: 'open', quoteNumbers: ['1003'] }, ALL, said('open', 'foljdfraga'),
    { mode: 'join', target: 'open' }],
  // No verified signal: a new conversation; the classifier may only offer an open case as merge.
  ['no case at all: a new case', {}, [], null, { mode: 'new', kind: 'huvud', routedBy: 'rule', confidence: 1, manualOnly: false, basis: 'none' }],
  ['only won, completed and closed cases: a new case, no guess', {}, [WON, DONE, LOST], null,
    { mode: 'new', routedBy: 'rule', confidence: 1, manualOnly: false, suggestMerge: undefined }],
  ['a quote number that is not the customer\'s is no signal', { quoteNumbers: ['9999'] }, [WON], null,
    { mode: 'new', basis: 'none', suggestMerge: undefined }],
  ['a quote number of two cases is no signal', { quoteNumbers: ['1002', '1003'] }, [OPEN, WON], said('open', 'foljdfraga'),
    { mode: 'new', suggestMerge: 'open', routedBy: 'ai', manualOnly: true, basis: 'none' }],
  ['classifier points at an open case: new case, offered as merge, manual', {}, ALL, said('open-old', 'andring'),
    { mode: 'new', kind: 'huvud', target: null, routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, suggestMerge: 'open-old' }],
  ['classifier points at a won case it was not shown: no guess', {}, ALL, said('won', 'andring'),
    { mode: 'new', routedBy: 'rule', suggestMerge: 'open', confidence: FALLBACK_CONFIDENCE }],
  ['classifier says new: a new case without suggestion, manual because the classifier decided', {}, ALL, said('new', 'ny_forfragan'),
    { mode: 'new', routedBy: 'ai', manualOnly: true, suggestMerge: undefined }],
  ['no classifier answer with open cases: the latest open case offered as merge', {}, ALL, null,
    { mode: 'new', routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true, suggestMerge: 'open' }],
  ['a replied-to case outside the list is no signal', reply('elsewhere'), [WON], null, { mode: 'new', basis: 'none' }],
];

describe('case routing: every row of the table', () => {
  it.each(rows)('%s', (_name, signals, cases, answer, expected) => {
    const route = routeCase(signals, cases, answer);
    for (const [key, value] of Object.entries(expected)) expect(route[key as keyof CaseRoute], key).toEqual(value);
  });

  it('never routes into a won case or offers one as merge without a verified signal', () => {
    for (const answer of [null, said('won', 'andring'), said('won', 'foljdfraga'), said('new', 'ny_forfragan')]) {
      const route = routeCase({}, [WON, OPEN], answer);
      expect(route.mode).toBe('new');
      expect(route.target).toBeNull();
      expect(route.suggestMerge).not.toBe('won');
    }
  });

  it('a completed case never receives, from any signal', () => {
    for (const signals of [reply('done'), { quoteNumbers: ['1004'] }]) {
      for (const answer of [null, said('done', 'foljdfraga'), said('done', 'andring'), said('new', 'ny_forfragan')]) {
        expect(routeCase(signals, ALL, answer).mode).toBe('new');
      }
    }
  });
});

describe('what the classifier is shown', () => {
  it('with a signal only the anchor, and nothing for a completed or closed anchor', () => {
    expect(classifierCases(reply('won'), ALL).map(c => c.id)).toEqual(['won']);
    expect(classifierCases(reply('open'), ALL).map(c => c.id)).toEqual(['open']);
    expect(classifierCases(reply('done'), ALL)).toEqual([]);
    expect(classifierCases(reply('lost'), ALL)).toEqual([]);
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

describe('the notice on the draft', () => {
  it('names the quote to check, and stays silent for a certain route', () => {
    expect(caseRouteWarning(routeCase({}, ALL, said('open-old', 'andring')), ALL)).toBe('Gäller eventuellt #1001, kontrollera');
    expect(caseRouteWarning(routeCase({}, [kase('x')], null), [kase('x')])).toBe('Gäller eventuellt ett tidigare ärende, kontrollera');
    expect(caseRouteWarning(routeCase(reply('won'), ALL, said('won', 'andring')), ALL)).toBe('Sorterat som tillägg till #1003, kontrollera');
    expect(caseRouteWarning(routeCase(reply('won'), ALL, null), ALL)).toBe('Gäller eventuellt en ändring av #1003, kontrollera');
    expect(caseRouteWarning(routeCase(reply('won'), ALL, said('won', 'foljdfraga')), ALL)).toBeNull();
    expect(caseRouteWarning(routeCase(reply('open'), ALL, said('open', 'andring')), ALL)).toBeNull();
    expect(caseRouteWarning(routeCase({}, [], null), [])).toBeNull();
  });
});
