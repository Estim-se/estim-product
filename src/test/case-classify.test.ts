// Cases, step 9: the classifier call (supabase/functions/_shared/case-classify.ts) with a fake model. Code rejects an
// answer whose case is not in the list, whose relation contradicts it or whose evidence is not in the message.
import { describe, expect, it, vi } from 'vitest';
import {
  acceptCaseAnswer, caseClassifyPrompt, classifyCase, CASE_CLASSIFY_TOOL, type ToolCall,
} from '../../supabase/functions/_shared/case-classify.ts';
import type { CustomerCase } from '../../supabase/functions/_shared/case-routing.ts';

const cases: CustomerCase[] = [
  { id: 'thread-open', status: 'svar', quoteNrs: ['1001', '1002'], completed: false, lastActivity: '2026-12-10T09:00:00Z', kind: 'huvud', job: 'Badrum\nrenovering' },
  { id: 'thread-won', status: 'vunnen', quoteNrs: ['1003'], completed: false, lastActivity: null, kind: 'tillagg', job: null },
];
const message = { subject: 'Fråga om badrummet', text: 'Hej! Kan ni även byta golvbrunnen i badrummet? Mvh Eva' };
const fake = (data: unknown): ToolCall => vi.fn(async () => ({ data, model: 'fake-model', inputTokens: 10, outputTokens: 5, durationMs: 3 }));

describe('the prompt', () => {
  it('shows one line per case under a short key, never a database id, then the message', () => {
    const { content, keys } = caseClassifyPrompt(message, cases);
    expect([...keys]).toEqual([['A', 'thread-open'], ['B', 'thread-won']]);
    expect(content).toContain('A | Offert #1002 | pågående | Badrum renovering | senast 2026-12-10');
    expect(content).toContain('B | Offert #1003 | vunnen (kunden har godkänt offerten) | tillägg');
    expect(content).not.toContain('thread-');
    expect(content).toContain('Kan ni även byta golvbrunnen');
  });
  it('asks for case_id, relation and evidence', () => {
    expect(CASE_CLASSIFY_TOOL.input_schema.required).toEqual(['case_id', 'relation', 'evidence']);
  });
});

describe('code checks the answer', () => {
  const { keys } = caseClassifyPrompt(message, cases);
  const text = `Ämne: ${message.subject}\n\n${message.text}`;
  it.each([
    ['a listed case with quoted evidence', { case_id: 'B', relation: 'andring', evidence: 'byta golvbrunnen' }, { caseId: 'thread-won', relation: 'andring' }],
    ['evidence with other spacing and case', { case_id: 'A', relation: 'foljdfraga', evidence: '  KAN NI ÄVEN  byta golvbrunnen? ' }, { caseId: 'thread-open', relation: 'foljdfraga' }],
    ['evidence from the subject', { case_id: 'A', relation: 'foljdfraga', evidence: 'Fråga om badrummet' }, { caseId: 'thread-open', relation: 'foljdfraga' }],
    ['new with ny_forfragan', { case_id: 'new', relation: 'ny_forfragan', evidence: 'byta golvbrunnen' }, { caseId: 'new', relation: 'ny_forfragan' }],
    ['a case not in the list', { case_id: 'C', relation: 'andring', evidence: 'byta golvbrunnen' }, null],
    ['a database id instead of a key', { case_id: 'thread-won', relation: 'andring', evidence: 'byta golvbrunnen' }, null],
    ['evidence not in the message', { case_id: 'B', relation: 'andring', evidence: 'byta hela taket' }, null],
    ['evidence too short', { case_id: 'B', relation: 'andring', evidence: 'ka' }, null],
    ['an unknown relation', { case_id: 'B', relation: 'tillagg', evidence: 'byta golvbrunnen' }, null],
    ['new with another relation', { case_id: 'new', relation: 'andring', evidence: 'byta golvbrunnen' }, null],
    ['a case with ny_forfragan', { case_id: 'A', relation: 'ny_forfragan', evidence: 'byta golvbrunnen' }, null],
    ['no object', 'B', null],
  ])('%s', (_name, raw, expected) => {
    expect(acceptCaseAnswer(raw, text, keys)).toEqual(expected);
  });
});

describe('the call', () => {
  it('makes no call without cases', async () => {
    const call = fake({});
    expect((await classifyCase(call, message, [])).answer).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
  it('uses the forced tool, the given model and returns the accepted answer with log data only', async () => {
    const call = fake({ case_id: 'B', relation: 'andring', evidence: 'byta golvbrunnen' });
    const result = await classifyCase(call, message, cases, 'small-model');
    expect(result.answer).toEqual({ caseId: 'thread-won', relation: 'andring' });
    expect(result.log).toEqual({ model: 'fake-model', inputTokens: 10, outputTokens: 5, durationMs: 3, accepted: true });
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ model: 'small-model', tool: CASE_CLASSIFY_TOOL, maxTokens: 300 }));
  });
  it('a rejected answer and a failed call give no answer', async () => {
    expect((await classifyCase(fake({ case_id: 'B', relation: 'andring', evidence: 'påhittat citat' }), message, cases)).answer).toBeNull();
    const failing: ToolCall = vi.fn(async () => { throw new TypeError('network'); });
    expect(await classifyCase(failing, message, cases)).toEqual({ answer: null, log: { accepted: false, error: 'TypeError' } });
  });
});
