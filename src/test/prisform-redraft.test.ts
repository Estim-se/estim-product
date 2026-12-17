// Plan item 29: when a draft a person changed still speaks of an estimate after the quote became final.
import { describe, expect, it } from 'vitest';
import { estimateLeftInDraft } from '@/lib/prisform-redraft';

const draft = (text: string, edited = true, busy = false) => ({ text, edited, busy });

describe('estimateLeftInDraft', () => {
  it('is true for a final quote whose changed draft still speaks of an estimate', () => {
    expect(estimateLeftInDraft({ prisform: 'fast' }, draft('Här kommer en prisuppskattning på jobbet.'))).toBe(true);
    expect(estimateLeftInDraft({ prisform: 'fast' }, draft('Det blir ca 12 500 kr.'))).toBe(true);
    expect(estimateLeftInDraft({ prisform: 'fast' }, draft('Uppskattningsvis två dagar.'))).toBe(true);
  });
  it('is false while the quote is an estimate, for the AI\'s unchanged draft, while the AI writes, or without such words', () => {
    expect(estimateLeftInDraft({ prisform: 'ungefar' }, draft('Här kommer en prisuppskattning.'))).toBe(false);
    expect(estimateLeftInDraft({ prisform: 'fast' }, draft('Här kommer en prisuppskattning.', false))).toBe(false);
    expect(estimateLeftInDraft({ prisform: 'fast' }, draft('Här kommer en prisuppskattning.', true, true))).toBe(false);
    expect(estimateLeftInDraft({ prisform: 'fast' }, draft('Priset är 12 500 kr, fast pris.'))).toBe(false);
    expect(estimateLeftInDraft(null, draft('prisuppskattning'))).toBe(false);
  });
});
