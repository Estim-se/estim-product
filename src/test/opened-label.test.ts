// Plan item 16: the label beside a sent quote says the customer's decision, and never the demo data's "Öppnad 3 ggr".
import { describe, expect, it } from 'vitest';
import { decisionStatus } from '@/lib/opened-label';

const sent = (decision: string) => ({ nr: '1004', version: 1, decision, openedAt: null, decidedAt: null, reason: null });

describe('decisionStatus', () => {
  it('shows the decision once the customer has decided', () => {
    expect(decisionStatus({ status: 'oppnad', sentQuote: sent('proceeded') as never })?.[0]).toBe('Vill gå vidare');
    expect(decisionStatus({ status: 'skickad', sentQuote: sent('accepted') as never })?.[0]).toBe('Godkänd');
    expect(decisionStatus({ status: 'oppnad', sentQuote: sent('declined') as never })?.[0]).toBe('Avböjd');
  });
  it('an opened quote without a decision says "Öppnad", with no count', () => {
    expect(decisionStatus({ status: 'oppnad', sentQuote: sent('pending') as never })).toEqual(['Öppnad', 'chip-pink']);
    expect(decisionStatus({ status: 'oppnad' })).toEqual(['Öppnad', 'chip-pink']);
  });
  it('leaves every other state to today\'s label', () => {
    expect(decisionStatus({ status: 'skickad', sentQuote: sent('pending') as never })).toBeNull();
    expect(decisionStatus({ status: 'svar', sentQuote: sent('proceeded') as never })).toBeNull();
    expect(decisionStatus({ status: 'vunnen', sentQuote: sent('accepted') as never })).toBeNull();
  });
});
