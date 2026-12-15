// Cases, step 4 of #362: one reply per conversation. The pure rules of supabase/functions/_shared/case-view.ts (what a
// case sees of a message) and supabase/functions/_shared/case-reply.ts (who drafts, the other cases' block, the amount
// check per case, the craftsman's choice). Synthetic data only.
import { describe, expect, it } from 'vitest';
import { caseMessageText, type CaseLink } from '../../supabase/functions/_shared/case-view.ts';
import {
  CASE_CHOICE_WAIT, caseAmountProblems, caseChoiceAskLine, caseChoiceWaits, caseDraftDecision, caseNeedsReview, caseOpenQuestions,
  caseQuoteState, caseTitle, caseTotals, namesQuote, otherCase, otherCasesBlock, ownCaseText, replySentences, spokenQuote,
  withCaseAmountProblems, type OtherCase,
} from '../../supabase/functions/_shared/case-reply.ts';
import type { Quote } from '../../supabase/functions/_shared/calc.ts';

// Laddbox: 20 000 kr exkl. moms, 25 000 kr inkl. moms, ROT 3 000 kr, 22 000 kr efter ROT.
const LADDBOX: Quote = { nr: '1004', owners: 1, addOn: false, prisform: 'fast', lines: [
  { t: 'Installation laddbox', typ: 'arbete', q: 1, u: 'st', p: 8000, rot: true },
  { t: 'Laddbox 11 kW', typ: 'material', q: 1, u: 'st', p: 12000, rot: false },
] };
// Belysning: 4 200 kr exkl. moms, 5 250 kr inkl. moms, ROT 1 125 kr, 4 125 kr efter ROT.
const BELYSNING: Quote = { nr: '1005', owners: 1, addOn: false, prisform: 'fast', lines: [
  { t: 'Montering spotlights', typ: 'arbete', q: 6, u: 'st', p: 500, rot: true },
  { t: 'Spotlight LED', typ: 'material', q: 6, u: 'st', p: 200, rot: false },
] };
const TEXT = 'Hej! Laddboxen laddar inte bilen längre. Och vad skulle sex spotlights i hallen kosta?';
const NEWEST = { id: 'm3', thread_id: 'belysning', text: TEXT };
const LINKS: CaseLink[] = [{ message_id: 'm3', thread_id: 'laddbox', evidence: ['Laddboxen laddar inte bilen längre.'], linked_by: 'ai' }];
const other = (o: Partial<OtherCase> = {}): OtherCase => ({ threadId: 'laddbox', title: 'Laddbox', state: 'vunnen', quote: LADDBOX,
  words: 'Laddboxen laddar inte bilen längre.', openQuestions: [], ...o });

describe('caseMessageText (contract rule 1)', () => {
  it('a message stored in the case is its full text minus the excerpts linked to other cases', () => {
    expect(caseMessageText(NEWEST, 'belysning', LINKS)).toBe('Hej! Och vad skulle sex spotlights i hallen kosta?');
  });
  it('a message stored in the case without links is its full text, unchanged', () => {
    expect(caseMessageText(NEWEST, 'belysning', [])).toBe(TEXT);
    expect(caseMessageText(NEWEST, 'belysning', [{ ...LINKS[0]!, message_id: 'other' }])).toBe(TEXT);
  });
  it('a message linked to the case is only its evidence; a person\'s link is the full text', () => {
    expect(caseMessageText(NEWEST, 'laddbox', LINKS)).toBe('Laddboxen laddar inte bilen längre.');
    expect(caseMessageText(NEWEST, 'laddbox', [{ message_id: 'm3', thread_id: 'laddbox', evidence: [], linked_by: 'person' }])).toBe(TEXT);
  });
  it('evidence that is not in the message is never shown as the customer\'s words', () => {
    expect(caseMessageText(NEWEST, 'laddbox', [{ ...LINKS[0]!, evidence: ['Laddboxen är trasig.'] }])).toBeNull();
    expect(caseMessageText(NEWEST, 'laddbox', [{ ...LINKS[0]!, evidence: ['Laddboxen är trasig.', 'sex spotlights'] }])).toBe('sex spotlights');
  });
  it('a message neither stored in nor linked to the case does not concern it', () => {
    expect(caseMessageText(NEWEST, 'kok', LINKS)).toBeNull();
  });
  it('a stored message whose words all belong to other cases does not concern the case', () => {
    expect(caseMessageText({ id: 'm', thread_id: 'a', text: 'Laddboxen laddar inte.' }, 'a', [{ message_id: 'm', thread_id: 'b', evidence: ['Laddboxen laddar inte'], linked_by: 'rule' }])).toBeNull();
  });
  it('a longer excerpt is removed whole even when a shorter one sits inside it', () => {
    const m = { id: 'm', thread_id: 'a', text: 'Ta laddboxen i garaget också. Och lampan.' };
    const links: CaseLink[] = [{ message_id: 'm', thread_id: 'b', evidence: ['laddboxen'], linked_by: 'ai' }, { message_id: 'm', thread_id: 'c', evidence: ['Ta laddboxen i garaget också.'], linked_by: 'ai' }];
    expect(caseMessageText(m, 'a', links)).toBe('Och lampan.');
  });
});

describe('caseDraftDecision (contract rule 3): only the case holding the newest customer message drafts', () => {
  const members = ['laddbox', 'belysning'];
  it('the case where the newest message is stored drafts', () => {
    expect(caseDraftDecision('belysning', members, NEWEST)).toEqual({ draft: true });
  });
  it('another case of the conversation writes nothing, whether the message is linked to it or not', () => {
    expect(caseDraftDecision('laddbox', members, NEWEST)).toEqual({ draft: false, primary: 'belysning' });
    expect(caseDraftDecision('kok', [...members, 'kok'], NEWEST)).toEqual({ draft: false, primary: 'belysning' });
  });
  it('no customer message, or one outside the conversation: the case drafts as today', () => {
    expect(caseDraftDecision('laddbox', members, null)).toEqual({ draft: true });
    expect(caseDraftDecision('laddbox', members, { thread_id: 'elsewhere' })).toEqual({ draft: true });
  });
});

describe('the other case as the drafting case sees it', () => {
  it('state: won, a quote that reached the customer, else a draft', () => {
    expect(caseQuoteState('vunnen', false)).toBe('vunnen');
    expect(caseQuoteState('skickad', true)).toBe('skickad');
    expect(caseQuoteState('svar', true)).toBe('skickad');
    expect(caseQuoteState('svar', false)).toBe('utkast');
  });
  it('title from the interpretation, then the thread\'s job', () => {
    expect(caseTitle({ job_title: ' Laddbox i garaget ' }, 'Re: offert')).toBe('Laddbox i garaget');
    expect(caseTitle({}, 'Laddbox')).toBe('Laddbox');
    expect(caseTitle(null, null)).toBe('Ärende');
  });
  it('open questions: the list\'s open and asked ones, else the follow-up questions', () => {
    const list = { items: [
      { id: 'q1', text: 'Vilken bil har du?', status: 'stalld', asked: 1, asked_at: null, evidence: null, likely: false },
      { id: 'q2', text: 'Hur lång är kabeln?', status: 'besvarad', asked: 1, asked_at: null, evidence: '10 m', likely: false },
      { id: 'q3', text: 'Har du en jordfelsbrytare?', status: 'oppen', asked: 0, asked_at: null, evidence: null, likely: false },
    ] };
    expect(caseOpenQuestions({ question_list: list, follow_up_questions: ['X?'] })).toEqual(['Vilken bil har du?', 'Har du en jordfelsbrytare?']);
    expect(caseOpenQuestions({ follow_up_questions: ['Vilken bil har du?', 3] })).toEqual(['Vilken bil har du?']);
  });
  it('is built from its own thread and quote, with only the customer\'s words for it', () => {
    const c = otherCase({ thread: { id: 'laddbox', job: 'Laddbox', status: 'vunnen', interpretation: { job_title: 'Laddbox i garaget' } }, quote: LADDBOX, quoteSent: true, newest: NEWEST, links: LINKS });
    expect(c).toEqual({ threadId: 'laddbox', title: 'Laddbox i garaget', state: 'vunnen', quote: LADDBOX, words: 'Laddboxen laddar inte bilen längre.', openQuestions: [] });
    expect(otherCase({ thread: { id: 'kok' }, quote: null, quoteSent: false, newest: NEWEST, links: LINKS })).toBeNull();
  });
  it('its quote may be mentioned only once the customer has received it', () => {
    expect(spokenQuote(other())).toBe(LADDBOX);
    expect(spokenQuote(other({ state: 'skickad' }))).toBe(LADDBOX);
    expect(spokenQuote(other({ state: 'utkast' }))).toBeNull();
    expect(spokenQuote(other({ quote: null }))).toBeNull();
  });
  it('its totals: with and without ROT', () => {
    expect(caseTotals(LADDBOX)).toEqual(expect.arrayContaining([25000, 22000]));
    expect(caseTotals(LADDBOX)).not.toContain(10000); // a line, not a total
  });
});

describe('otherCasesBlock', () => {
  it('names the job, the state, the customer\'s words, the open questions and the quote\'s own number and total', () => {
    const block = otherCasesBlock([other({ openQuestions: ['Vilken bil har du?'] })]);
    expect(block).toContain('ÄRENDE: Laddbox');
    expect(block).toContain('Läge: vunnen');
    expect(block).toContain('  Laddboxen laddar inte bilen längre.');
    expect(block).toContain('  - Vilken bil har du?');
    expect(block).toContain('Offert #1004 (fast pris): totalt 25 000 kr inkl. moms, 22 000 kr efter ROT-avdrag.');
    expect(block).toContain('Offertrader: Installation laddbox, Laddbox 11 kW');
    expect(block).toContain('Prissätt aldrig ett annat ärende på nytt');
    expect(block).not.toMatch(/[–]|kanske/);
  });
  it('a quote the customer has not received gives no amount', () => {
    const block = otherCasesBlock([other({ state: 'utkast' })]);
    expect(block).toContain('Nämn inga belopp för detta ärende. Offert #1004 har kunden inte fått.');
    expect(block).not.toContain('25 000');
  });
  it('no other case: nothing', () => {
    expect(otherCasesBlock([])).toBe('');
  });
});

describe('caseAmountProblems: every amount belongs to the quote of the case its sentence is about', () => {
  it('sentences, and quote numbers in them', () => {
    expect(replySentences('Hej Anna! Det blir 5 250 kr inkl. moms. Offert #1004 gäller.\nHälsningar')).toEqual(['Hej Anna!', 'Det blir 5 250 kr inkl. moms.', 'Offert #1004 gäller.', 'Hälsningar']);
    expect(namesQuote('Offert #1004 gäller', '1004')).toBe(true);
    expect(namesQuote('offerten nr 1004 gäller', '1004')).toBe(true);
    expect(namesQuote('offert 10045', '1004')).toBe(false);
    expect(namesQuote('1004 kr', '1004')).toBe(false);
  });
  it('this case\'s amounts and the other case\'s total next to its number pass', () => {
    const text = 'Sex spotlights blir 5 250 kr inkl. moms, 4 125 kr efter ROT-avdrag. Laddboxen i offert #1004 på 25 000 kr felsöker vi.';
    expect(caseAmountProblems(text, BELYSNING, [other()])).toEqual([]);
  });
  it('the other case\'s total without its number is a problem', () => {
    expect(caseAmountProblems('Laddboxen kostade 25 000 kr.', BELYSNING, [other()])).toEqual(['Belopp för ett annat ärende utan offertnumret: 25000 kr (offert #1004). Nämn beloppet bara i samma mening som offertnumret']);
  });
  it('an amount that matches no case\'s quote is a problem, also next to another case\'s number', () => {
    expect(caseAmountProblems('Det blir 7 000 kr.', BELYSNING, [other()])).toEqual(['Belopp som inte finns i kalkylen: 7000 kr']);
    expect(caseAmountProblems('Offert #1004 blir nu 30 000 kr.', BELYSNING, [other()])).toEqual(expect.arrayContaining(['Belopp som inte finns i det andra ärendets offert: 30000 kr (offert #1004). Nämn bara offertens total ur ANDRA ÄRENDEN']));
  });
  it('a line price of the other case is not its total', () => {
    expect(caseAmountProblems('Offert #1004 har en laddbox för 15 000 kr.', BELYSNING, [other()])).toHaveLength(1);
  });
  it('a quote the customer has not received allows no amount at all', () => {
    expect(caseAmountProblems('Offert #1004 ligger på 25 000 kr.', BELYSNING, [other({ state: 'utkast' })])).toHaveLength(1);
  });
  it('re-pricing or re-quoting the other case is a problem', () => {
    expect(caseAmountProblems('Vi skickar en ny offert för offert #1004.', BELYSNING, [other()])).toEqual(['Ärenderegel: prissätt eller ändra inte offert #1004 i det här svaret']);
    expect(caseAmountProblems('Vi räknar om offert #1004.', BELYSNING, [other()])).toEqual(['Ärenderegel: prissätt eller ändra inte offert #1004 i det här svaret']);
    expect(caseAmountProblems('Offert #1004 gäller som den är.', BELYSNING, [other()])).toEqual([]);
  });
  it('without a quote of its own the case may only name the other case\'s total', () => {
    expect(caseAmountProblems('Offert #1004 på 25 000 kr gäller. Belysningen blir 5 250 kr.', null, [other()])).toEqual(['Belopp som inte finns i kalkylen: 5250 kr']);
  });
  it('replaces the existing check\'s amount problem and keeps every other problem', () => {
    const before = ['Belopp som inte finns i kalkylen: 25000 kr', "'Fast pris' används men offerten är en uppskattning"];
    expect(withCaseAmountProblems(before, 'Offert #1004 på 25 000 kr gäller.', BELYSNING, [other()])).toEqual(["'Fast pris' används men offerten är en uppskattning"]);
  });
  it('what the reply says about this case leaves out the sentences naming another case\'s quote', () => {
    expect(ownCaseText('Sex spotlights blir 5 250 kr. Offert #1004 på 25 000 kr gäller.', [other()])).toBe('Sex spotlights blir 5 250 kr.');
  });
  it('amount and case problems keep the draft for a person', () => {
    expect(caseNeedsReview(['Belopp för ett annat ärende utan offertnumret: 25000 kr (offert #1004)'])).toBe(true);
    expect(caseNeedsReview(['Ärenderegel: prissätt eller ändra inte offert #1004 i det här svaret'])).toBe(true);
    expect(caseNeedsReview(['Inget platsbesök för det här jobbet'])).toBe(false);
  });
});

describe('the craftsman\'s choice for a new job (contract rule 5)', () => {
  const asks = [{ from: 'kund', text: 'Vad skulle sex spotlights kosta?' }];
  it('vantar: a reply that would carry a price waits', () => {
    expect(caseChoiceWaits({ state: 'vantar', askFirst: false, declineAll: false, quote: BELYSNING, messages: asks })).toBe(true);
  });
  it('vantar: while questions are asked, without a priced quote, or once chosen, the reply is written', () => {
    expect(caseChoiceWaits({ state: 'vantar', askFirst: true, declineAll: false, quote: BELYSNING, messages: asks })).toBe(false);
    expect(caseChoiceWaits({ state: 'vantar', askFirst: false, declineAll: false, quote: null, messages: asks })).toBe(false);
    expect(caseChoiceWaits({ state: 'vantar', askFirst: false, declineAll: true, quote: BELYSNING, messages: asks })).toBe(false);
    for (const state of ['fraga', 'eget', null] as const) expect(caseChoiceWaits({ state, askFirst: false, declineAll: false, quote: BELYSNING, messages: asks })).toBe(false);
  });
  it('the notice and the question are plain Swedish without dashes', () => {
    expect(CASE_CHOICE_WAIT).toBe('Kunden nämner ett nytt jobb: välj Lägg i samma offert, Eget ärende eller Fråga kunden.');
    expect(caseChoiceAskLine('1004')).toContain('ska läggas till i offert #1004 eller bli en egen offert');
    expect(caseChoiceAskLine(null)).toContain('offerten kunden redan har fått');
    for (const t of [CASE_CHOICE_WAIT, caseChoiceAskLine('1004')]) expect(t).not.toMatch(/[–—]|kanske/);
  });
});
