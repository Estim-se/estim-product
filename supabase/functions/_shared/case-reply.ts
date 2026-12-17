// One reply per conversation (cases #362, step 4; flag CASES for the thread's channel). A conversation (one customer
// on one channel: in email one mail thread, in WhatsApp the chat) may hold several cases, each a thread with its own
// quote, draft and AI context (docs/channels/case-conversations.sql). Every rule here is channel-independent and pure;
// the database reads are in case-reply-lookup.ts and write-reply only calls them while CASES covers the channel.
//
// - Who drafts (contract rule 3): only the case holding the conversation's newest customer message writes a draft.
//   Every other case runs its interpretation only and writes nothing.
// - The drafting case answers for every other case that message is linked to: one block per case with its job, its
//   quote state, the customer's words for it (caseMessageText), its open questions and, only for a quote the customer
//   has already received, its own quote number and total.
// - Amounts are checked in code per sentence: an amount belongs to this case's quote, or to another case's quote only
//   in a sentence that names that quote's number. Anything else is a review problem, like the other reply checks.
// - The craftsman's choice for a new job after a sent quote (case_choices): 'vantar' writes no price draft and leaves
//   a notice, as the price gap stop does; 'fraga' asks the customer whether the job goes in the same quote.
import { allowedAmounts, findUnknownAmounts } from './amounts.ts';
import { calc, kr, type Quote } from './calc.ts';
import { caseMessageText, type CaseLink } from './case-view.ts';
import { readQuestionList } from './question-list.ts';
import { priceNeeded } from './reply-policy.ts';

export type CaseQuoteState = 'utkast' | 'skickad' | 'vunnen';
export type CaseChoiceState = 'vantar' | 'fraga' | 'eget';

export interface CaseMessage { id: string; thread_id: string; text: string }

export type CaseDraftDecision = { draft: true } | { draft: false; primary: string };

/**
 * Who drafts: the case where the conversation's newest customer message is stored. No conversation, no customer
 * message or a newest message outside the conversation's cases: this case drafts, as today.
 */
export function caseDraftDecision(caseId: string, members: readonly string[], newest: Pick<CaseMessage, 'thread_id'> | null): CaseDraftDecision {
  if (!newest || newest.thread_id === caseId || !members.includes(newest.thread_id)) return { draft: true };
  return { draft: false, primary: newest.thread_id };
}

/** Another case the newest customer message concerns, as the drafting case's reply sees it. */
export interface OtherCase {
  threadId: string;
  title: string;
  state: CaseQuoteState;
  /** Its latest quote version (null: none, or it could not be read). */
  quote: Quote | null;
  /** The customer's words for this case in the newest message. */
  words: string;
  openQuestions: string[];
}

/** A case's quote state as the app shows it: won, a quote that reached the customer, otherwise a draft. */
export function caseQuoteState(threadStatus: unknown, quoteSent: boolean): CaseQuoteState {
  return threadStatus === 'vunnen' ? 'vunnen' : quoteSent ? 'skickad' : 'utkast';
}

/** The case's title: the interpretation's job title, else the thread's job, else a plain word. */
export function caseTitle(interpretation: unknown, job: unknown): string {
  const fromAi = interpretation && typeof interpretation === 'object' ? (interpretation as Record<string, unknown>)['job_title'] : null;
  for (const v of [fromAi, job]) if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 120);
  return 'Ärende';
}

/** Open questions of a case: its question list's open or asked ones, else the interpretation's follow-up questions. */
export function caseOpenQuestions(interpretation: unknown): string[] {
  const i = interpretation && typeof interpretation === 'object' ? interpretation as Record<string, unknown> : {};
  const list = readQuestionList(i['question_list']);
  if (list.items.length) return list.items.filter(q => q.status === 'oppen' || q.status === 'stalld').map(q => q.text).slice(0, 3);
  const follow = i['follow_up_questions'];
  return Array.isArray(follow) ? follow.filter((q): q is string => typeof q === 'string' && q.trim() !== '').slice(0, 3) : [];
}

/** Builds the other case from what was read; null when the newest message does not concern it. */
export function otherCase(input: {
  thread: { id: string; job?: unknown; status?: unknown; interpretation?: unknown };
  quote: Quote | null; quoteSent: boolean; newest: CaseMessage; links: readonly CaseLink[];
}): OtherCase | null {
  const words = caseMessageText(input.newest, input.thread.id, input.links);
  if (words === null) return null;
  return {
    threadId: input.thread.id,
    title: caseTitle(input.thread.interpretation, input.thread.job),
    state: caseQuoteState(input.thread.status, input.quoteSent),
    quote: input.quote,
    words,
    openQuestions: caseOpenQuestions(input.thread.interpretation),
  };
}

/** Another case's quote may be mentioned only when the customer has received it (sent or won) and it has a total. */
export function spokenQuote(c: OtherCase): Quote | null {
  return c.state !== 'utkast' && c.quote && c.quote.lines.length && calc(c.quote).inkl > 0 ? c.quote : null;
}

const TOTAL_LABELS = ['Totalt inkl. moms', 'Att betala efter ROT', 'Nedre uppskattning inkl. moms', 'Övre uppskattning inkl. moms',
  'Nedre att betala efter ROT', 'Övre att betala efter ROT'];

/** The only amounts another case's quote may be mentioned with: its totals (with and without add-on, range ends). */
export function caseTotals(q: Quote): number[] {
  return allowedAmounts(q).filter(a => TOTAL_LABELS.some(l => a.label.startsWith(l))).map(a => a.value);
}

const stateWord: Record<CaseQuoteState, string> = { utkast: 'offerten är inte skickad', skickad: 'offerten är skickad, kunden har inte svarat', vunnen: 'vunnen, jobbet är beställt' };

/** The prompt block for the other cases; empty when there are none. */
export function otherCasesBlock(cases: readonly OtherCase[]): string {
  if (!cases.length) return '';
  const blocks = cases.map(c => {
    const q = spokenQuote(c);
    const total = q ? calc(q) : null;
    return [
      `ÄRENDE: ${c.title}`,
      `- Läge: ${c.quote ? stateWord[c.state] : 'ingen offert'}`,
      `- Kundens ord om detta ärende:\n${c.words.split('\n').map(l => '  ' + l).join('\n')}`,
      c.openQuestions.length ? `- Öppna frågor för detta ärende:\n${c.openQuestions.map(x => '  - ' + x).join('\n')}` : '',
      q && total
        ? `- Offert #${q.nr} (${q.prisform === 'fast' ? 'fast pris' : 'uppskattning'}): totalt ${kr(total.inkl)} inkl. moms${total.av > 0 ? `, ${kr(total.betala)} efter ROT-avdrag` : ''}. Enda belopp du får nämna för detta ärende, och bara i samma mening som "offert #${q.nr}".`
        : `- Nämn inga belopp för detta ärende${c.quote ? `. Offert #${c.quote.nr} har kunden inte fått` : ''}.`,
      c.quote?.lines.length ? `- Offertrader: ${c.quote.lines.map(l => l.t + (l.opt ? ' (tillval)' : '')).join(', ')}` : '',
    ].filter(Boolean).join('\n');
  });
  return ['ANDRA ÄRENDEN SOM KUNDENS SENASTE MEDDELANDE GÄLLER (samma konversation; ditt svar är det enda svaret och besvarar kundens ord om varje ärende kort):',
    ...blocks,
    'REGLER FÖR ANDRA ÄRENDEN: Beloppen i FAKTA gäller bara det här ärendets jobb. Prissätt aldrig ett annat ärende på nytt, ändra inte dess offert och lova ingen ny eller ändrad offert för det. '
      + 'Ett annat ärendes offert nämns bara med sitt nummer och sin total ur raden ovan. Kan du inte besvara något om ett annat ärende, säg att ni återkommer om det.',
  ].join('\n\n');
}

// A sentence ends at . ! ? before a capital letter, a digit or a quote mark, or at a line break; "inkl. moms" stays whole.
const SENTENCE_END = /(?<=[.!?])\s+(?=[\p{Lu}\d"'(«])|\n+/u;
export function replySentences(text: string): string[] {
  return text.split(SENTENCE_END).map(s => s.trim()).filter(Boolean);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** True when the sentence names this quote number ("#1004", "offert 1004", "offerten nr 1004"). */
export function namesQuote(sentence: string, nr: string): boolean {
  if (!nr.trim()) return false;
  return new RegExp(`(?:#\\s*|offert(?:en)?\\s+(?:nr\\.?\\s*|nummer\\s+)?)${escape(nr.trim())}(?!\\d)`, 'iu').test(sentence);
}

const amountsIn = (sentence: string) => findUnknownAmounts(sentence, null);
const near = (values: readonly number[], n: number) => values.some(v => Math.abs(v - n) <= 1);
// Words that re-price or re-quote (\b does not see Swedish letters, so word starts are lookbehinds).
const REQUOTE = /(?<!\p{L})(?:ny|nya|nytt|uppdaterad|uppdaterade|ändrad|ändrade|reviderad|reviderade)\s+(?:offert|pris)|(?<!\p{L})ändra(?:r|t)?\s+(?:priset|offerten)|(?<!\p{L})räkna(?:r)?\s+om(?!\p{L})/iu;

/** The sentences that name no other case's quote: what the reply says about this case. */
export function ownCaseText(text: string, others: readonly OtherCase[]): string {
  const numbers = others.flatMap(c => c.quote ? [c.quote.nr] : []);
  return replySentences(text).filter(s => !numbers.some(nr => namesQuote(s, nr))).join('\n');
}

/**
 * Every kr amount must come from the quote of the case its sentence is about: this case's quote (any amount the
 * existing check allows), or another case's quote total in a sentence that names that quote's number. A sentence
 * naming another case's quote must not re-price or re-quote it. Problems start with "Belopp" or "Ärenderegel:".
 */
export function caseAmountProblems(text: string, own: Quote | null, others: readonly OtherCase[]): string[] {
  const ownAllowed = own ? allowedAmounts(own).map(a => a.value) : [];
  const unknown: number[] = [];
  const unnamed: string[] = [];
  const foreign = new Set<string>();
  const requote = new Set<string>();
  for (const sentence of replySentences(text)) {
    const named = others.filter(c => c.quote && namesQuote(sentence, c.quote.nr));
    const allowed = [...ownAllowed, ...named.flatMap(c => { const q = spokenQuote(c); return q ? caseTotals(q) : []; })];
    for (const c of named) if (REQUOTE.test(sentence)) requote.add(c.quote!.nr);
    for (const n of amountsIn(sentence)) {
      if (near(allowed, n)) continue;
      const owner = others.find(c => { const q = spokenQuote(c); return q && near(caseTotals(q), n); });
      if (owner && !named.includes(owner)) unnamed.push(`${n} kr (offert #${owner.quote!.nr})`);
      else if (named.length) named.forEach(c => foreign.add(`${n} kr (offert #${c.quote!.nr})`));
      else unknown.push(n);
    }
  }
  const p: string[] = [];
  if (unknown.length) p.push(`Belopp som inte finns i kalkylen: ${unknown.join(', ')} kr`);
  if (foreign.size) p.push(`Belopp som inte finns i det andra ärendets offert: ${[...foreign].join(', ')}. Nämn bara offertens total ur ANDRA ÄRENDEN`);
  if (unnamed.length) p.push(`Belopp för ett annat ärende utan offertnumret: ${unnamed.join(', ')}. Nämn beloppet bara i samma mening som offertnumret`);
  for (const nr of requote) p.push(`Ärenderegel: prissätt eller ändra inte offert #${nr} i det här svaret`);
  return p;
}

/** The existing check's amount problem is replaced by the per-case check; every other problem is kept as it was. */
export function withCaseAmountProblems(problems: readonly string[], text: string, own: Quote | null, others: readonly OtherCase[]): string[] {
  return [...problems.filter(p => !p.startsWith('Belopp som inte finns i kalkylen')), ...caseAmountProblems(text, own, others)];
}

/** Problems that keep a draft for a person on every channel (the email check only looks at its own prefixes). */
export function caseNeedsReview(problems: readonly string[]): boolean {
  return problems.some(p => p.startsWith('Belopp') || p.startsWith('Ärende'));
}

// The craftsman's choice for a new job after a sent quote (contract rule 5).

/** The draft notice while the choice waits; the same words the choice box uses. */
export const CASE_CHOICE_WAIT = 'Kunden nämner ett nytt jobb: välj Lägg i samma offert, Eget ärende eller Fråga kunden.';

/** Whether a draft's saved warnings carry the waiting-choice notice written by write-reply. */
export function hasCaseChoiceWait(warnings: readonly unknown[] | undefined | null): boolean {
  return Array.isArray(warnings) && warnings.some(w => w === CASE_CHOICE_WAIT);
}

/**
 * 'vantar': the reply would carry a price (the questions are done and a price is due for a priced quote), so no price
 * draft is written and the craftsman chooses first. While questions are asked, or without a priced quote, the reply is
 * written as usual.
 */
export function caseChoiceWaits(input: { state: CaseChoiceState | null; askFirst: boolean; declineAll: boolean; quote: Quote | null; messages: { from: string; text: string }[] }): boolean {
  if (input.state !== 'vantar' || input.askFirst || input.declineAll || !input.quote) return false;
  return calc(input.quote).inkl > 0 && priceNeeded(input.messages, input.quote);
}

/**
 * PRICE_BEFORE_NEW_JOB: the new-job choice gives way while a price is missing or "Gör ni detta?" is open, so the
 * craftsman prices or declines first; the choice is asked for on the run after it.
 */
export function priceBeforeChoice(input: { choiceWait: boolean; missing: number; jobAsk: number }): boolean {
  return input.choiceWait && (input.missing > 0 || input.jobAsk > 0);
}

/** 'fraga': the price line of the reply that asks the customer. */
export function caseChoiceAskLine(parentNr: string | null): string {
  const quote = parentNr ? `offert #${parentNr}` : 'offerten kunden redan har fått';
  return `VAL FÖR NYTT JOBB: Kunden har redan fått ${quote} för ett annat jobb. Fråga kunden kort och vänligt om det nya jobbet ska läggas till i ${quote} eller bli en egen offert. `
    + 'Ge inga belopp, ingen prisuppskattning och ingen ny offert för det nya jobbet i det här svaret.';
}

export const CASE_CHOICE_ASK_FACTS = 'FAKTA: Inga belopp för det nya jobbet i det här svaret.';
export const CASE_CHOICE_ASK_PROBLEM = 'Ärenderegel: inga belopp för det nya jobbet; fråga först om samma offert eller egen offert';
export const CASE_CHOICE_ASK_MISSING = 'Ärenderegel: fråga kunden om det nya jobbet ska ligga i samma offert eller bli en egen offert';

/** A read about the conversation's cases failed: the draft is written as today but needs a person. */
export const CASE_READ_WARNING = 'Ärendena i konversationen kunde inte läsas: kontrollera att svaret gäller rätt ärende innan det skickas.';
