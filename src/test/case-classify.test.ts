// Cases: the classifier call (supabase/functions/_shared/case-classify.ts) with a fake model. It answers a list, one
// entry per case the message concerns; code rejects every entry whose case is not in the list, whose relation
// contradicts it, whose words are not a verbatim part of the message, or that says "separate" without the customer
// saying so.
import { describe, expect, it, vi } from 'vitest';
import {
  acceptCaseAnswers, caseClassifyPrompt, classifyCase, CASE_CLASSIFY_TOOL, type ToolCall, verbatimSpan,
} from '../../supabase/functions/_shared/case-classify.ts';
import type { CustomerCase } from '../../supabase/functions/_shared/case-routing.ts';

const cases: CustomerCase[] = [
  { id: 'thread-open', status: 'svar', quoteNrs: ['1001', '1002'], completed: false, lastActivity: '2026-12-10T09:00:00Z', kind: 'huvud', job: 'Uttag och\nladdbox' },
  { id: 'thread-won', status: 'vunnen', quoteNrs: ['1003'], completed: false, lastActivity: null, kind: 'tillagg', job: null },
  { id: 'thread-sent', status: 'skickad', quoteNrs: ['1004'], completed: false, lastActivity: null, kind: 'huvud', quoteOpen: true, job: 'Belysning' },
];
const text = 'Kan du ge info om vad ni använder för märke på laddbox? Jag tänker mig 5 spotlights.';
const message = { subject: 'Re: Uttag och laddbox', text };
const fake = (data: unknown): ToolCall => vi.fn(async () => ({ data, model: 'fake-model', inputTokens: 10, outputTokens: 5, durationMs: 3 }));
const entry = (o: Record<string, unknown>) => ({ separate: false, ...o });

describe('the prompt', () => {
  it('shows one line per case of the conversation under a short key, never a database id, then the message', () => {
    const { content, keys } = caseClassifyPrompt(message, cases);
    expect([...keys]).toEqual([['A', 'thread-open'], ['B', 'thread-won'], ['C', 'thread-sent']]);
    expect(content).toContain('A | Offert #1002 | pågående | Uttag och laddbox | senast 2026-12-10');
    expect(content).toContain('B | Offert #1003 | vunnen (kunden har godkänt offerten) | tillägg');
    expect(content).toContain('C | Offert #1004 | offerten skickad, kunden har inte svarat | Belysning');
    expect(content).not.toContain('thread-');
    expect(content).toContain('märke på laddbox');
  });
  it('asks for a list: case, relation, separate and the customer\'s words', () => {
    expect(CASE_CLASSIFY_TOOL.input_schema.required).toEqual(['cases']);
    expect(CASE_CLASSIFY_TOOL.input_schema.properties.cases.items.required).toEqual(['case', 'relation', 'separate', 'evidence']);
  });
  it('shows the company\'s latest message and which shown cases it covered, never database ids', () => {
    const latest = {
      text: 'Vi skickar offert för belysningen. Gällande laddboxen, har ni 3-fas i garaget?',
      caseIds: ['thread-sent', 'thread-open'],
      sentAt: '2026-12-11T10:00:00Z',
    };
    const { content } = caseClassifyPrompt({ subject: '', text: 'Ja, det har vi' }, cases, latest);
    expect(content).toContain('FIRMANS SENASTE MEDDELANDE (gällde: C (Offert #1004 – Belysning), A (Offert #1002 – Uttag och laddbox)):');
    expect(content).toContain('har ni 3-fas i garaget?');
    expect(content).not.toContain('thread-');
  });
  it('omits a stale company message when a newer case outside it was active after it', () => {
    const stale = { text: 'Passar måndag?', caseIds: ['thread-won'], sentAt: '2026-12-01T10:00:00Z' };
    const { content } = caseClassifyPrompt({ subject: '', text: 'Okej' }, cases, stale);
    expect(content).not.toContain('FIRMANS SENASTE MEDDELANDE');
  });
});

describe('verbatim words', () => {
  it.each([
    ['exact', 'märke på laddbox', 'märke på laddbox'],
    ['quote marks around', '"Jag tänker mig 5 spotlights."', 'Jag tänker mig 5 spotlights.'],
    ['other spacing and case: the message\'s own text is kept', 'JAG  tänker\nmig 5 spotlights', 'Jag tänker mig 5 spotlights'],
    ['not in the message', 'sex spotlights', null],
    ['too short', 'ka', null],
  ])('%s', (_name, quote, expected) => {
    expect(verbatimSpan(text, quote)).toBe(expected);
  });
  it('accepts a 2-character quote when it is the entire trimmed message', () => {
    expect(verbatimSpan('Ja', 'Ja')).toBe('Ja');
    expect(verbatimSpan('  Ok  ', 'ok')).toBe('Ok');
  });
});

describe('code checks every entry', () => {
  const { keys } = caseClassifyPrompt(message, cases);
  const accept = (...list: unknown[]) => acceptCaseAnswers({ cases: list }, text, keys);
  it('a message about two cases: one entry per case with its own words', () => {
    expect(accept(
      entry({ case: 'C', relation: 'foljdfraga', evidence: ['Jag tänker mig 5 spotlights.'] }),
      entry({ case: 'A', relation: 'foljdfraga', evidence: ['Kan du ge info om vad ni använder för märke på laddbox?'] }),
    )).toEqual({
      answers: [
        { caseId: 'thread-sent', relation: 'foljdfraga', separate: false, evidence: ['Jag tänker mig 5 spotlights.'] },
        { caseId: 'thread-open', relation: 'foljdfraga', separate: false, evidence: ['Kan du ge info om vad ni använder för märke på laddbox?'] },
      ],
      rejected: 0,
    });
  });
  it.each([
    ['a case not in the list', entry({ case: 'D', relation: 'andring', evidence: ['laddbox'] })],
    ['a database id instead of a key', entry({ case: 'thread-won', relation: 'andring', evidence: ['laddbox'] })],
    ['words not in the message', entry({ case: 'B', relation: 'andring', evidence: ['byta hela taket'] })],
    ['one of several words not in the message', entry({ case: 'B', relation: 'andring', evidence: ['laddbox', 'påhittat citat'] })],
    ['no words', entry({ case: 'B', relation: 'andring', evidence: [] })],
    ['words as a string, not a list', entry({ case: 'B', relation: 'andring', evidence: 'laddbox' })],
    ['words only from the subject line', entry({ case: 'A', relation: 'foljdfraga', evidence: ['Re: Uttag och laddbox'] })],
    ['an unknown relation', entry({ case: 'B', relation: 'tillagg', evidence: ['laddbox'] })],
    ['new with another relation', entry({ case: 'new', relation: 'andring', evidence: ['laddbox'] })],
    ['a case with ny_forfragan', entry({ case: 'A', relation: 'ny_forfragan', evidence: ['laddbox'] })],
    ['separate without the customer saying so', { case: 'new', relation: 'ny_forfragan', separate: true, evidence: ['5 spotlights'] }],
    ['separate on an existing case', { case: 'A', relation: 'andring', separate: true, evidence: ['laddbox'] }],
    ['no object', 'B'],
  ])('rejects %s', (_name, raw) => {
    expect(accept(raw)).toEqual({ answers: [], rejected: 1 });
  });
  it('keeps the entries that pass and counts the others', () => {
    const result = accept(
      entry({ case: 'A', relation: 'foljdfraga', evidence: ['märke på laddbox'] }),
      entry({ case: 'B', relation: 'andring', evidence: ['påhittat citat'] }),
    );
    expect(result.answers.map(a => a.caseId)).toEqual(['thread-open']);
    expect(result.rejected).toBe(1);
  });
  it('separate counts when the customer says it, in the words', () => {
    const own = 'Vi vill också ha ny belysning i badrummet, men det är ett separat jobb.';
    expect(acceptCaseAnswers({ cases: [{ case: 'new', relation: 'ny_forfragan', separate: true, evidence: ['ny belysning i badrummet', 'det är ett separat jobb'] }] }, own, keys))
      .toEqual({ answers: [{ caseId: 'new', relation: 'ny_forfragan', separate: true, evidence: ['ny belysning i badrummet', 'det är ett separat jobb'] }], rejected: 0 });
  });
  it('an answer without a list is one rejection', () => {
    expect(acceptCaseAnswers({ case_id: 'A', relation: 'foljdfraga', evidence: 'laddbox' }, text, keys)).toEqual({ answers: [], rejected: 1 });
  });
});

describe('the call', () => {
  it('makes no call without cases', async () => {
    const call = fake({});
    expect((await classifyCase(call, message, [])).answers).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
  it('uses the forced tool, the given model and returns the accepted entries with log data only', async () => {
    const call = fake({ cases: [entry({ case: 'A', relation: 'andring', evidence: ['märke på laddbox'] })] });
    const result = await classifyCase(call, message, cases, 'small-model');
    expect(result.answers).toEqual([{ caseId: 'thread-open', relation: 'andring', separate: false, evidence: ['märke på laddbox'] }]);
    expect(result.log).toEqual({ model: 'fake-model', inputTokens: 10, outputTokens: 5, durationMs: 3, accepted: true, entries: 1, rejected: 0 });
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ model: 'small-model', tool: CASE_CLASSIFY_TOOL }));
  });
  it('a rejected answer gives no entries and a failed call no answer', async () => {
    const rejected = await classifyCase(fake({ cases: [entry({ case: 'B', relation: 'andring', evidence: ['påhittat citat'] })] }), message, cases);
    expect(rejected.answers).toEqual([]);
    expect(rejected.rejected).toBe(1);
    const failing: ToolCall = vi.fn(async () => { throw new TypeError('network'); });
    expect(await classifyCase(failing, message, cases)).toEqual({ answers: null, rejected: 0, log: { accepted: false, error: 'TypeError' } });
  });
  it('passes latestCompany into the prompt sent to the model', async () => {
    const call = fake({ cases: [entry({ case: 'A', relation: 'foljdfraga', evidence: ['Ja, kör'] })] });
    const latest = { text: 'Kan vi börja på tisdag?', caseIds: ['thread-open'], sentAt: '2026-12-11T10:00:00Z' };
    const result = await classifyCase(call, { subject: '', text: 'Ja, kör' }, cases, 'small-model', latest);
    expect(result.answers).toEqual([{ caseId: 'thread-open', relation: 'foljdfraga', separate: false, evidence: ['Ja, kör'] }]);
    expect(call).toHaveBeenCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ content: expect.stringContaining('FIRMANS SENASTE MEDDELANDE') })],
    }));
  });
});
