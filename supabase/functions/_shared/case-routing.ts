// Cases: which case (thread) an incoming customer message belongs to (flag CASES, parts email and whatsapp; decisions
// in docs/channels/thread-cases-display.md and #362, SQL in docs/channels/thread-cases.sql and
// docs/channels/case-conversations.sql). Pure rules: no I/O, no model call and no channel code, so every channel
// adapter (email: In-Reply-To/References, WhatsApp: the chat) feeds the same table and the app's tests run it.
//
// A conversation is one customer on one channel (one mail thread, one WhatsApp chat) and holds one or more cases. A
// verified signal points at a case (the anchor); the anchor picks the CONVERSATION, and the classifier (case-classify.ts)
// chooses among every case in it that is open or won and not completed, never only the anchor. Its answer is a list:
// one entry per case the message concerns, each with the customer's own words (checked in code). The message is
// stored in one case (the primary) and linked to every other case it concerns.
//
//   per answer entry (a case the classifier was shown, or "new"):
//     open case,  follow-up or change            -> stored in it / linked to it (a change becomes a new quote version)
//     won case,   follow-up                      -> stored in it / linked to it, keep_status (stays 'vunnen')
//     won case,   change                         -> new add-on case ('tillagg', own quote) linked to the won case
//     new job, the conversation's open case has
//       no quote sent                            -> the same case (a new version), unless the customer says it is
//                                                   separate or another address (`separate`, words checked): new case
//       a sent quote the customer has not answered -> new case + estim_case_choice_open (the craftsman chooses)
//     new job, no open case (won / completed)    -> new case
//   every new case made from a signal joins the anchor's conversation.
//   no usable answer (none, failed, rejected), as before:
//     completed anchor -> new case 'uppfoljning' linked to it    closed anchor -> new case
//     won anchor       -> stays, keep_status, flagged             open anchor   -> stays, never sent automatically
//   no signal (a new mail thread or chat topic): its own conversation, as before:
//     no open case -> new case; the classifier points at an open case -> new case with that case offered as merge
//     ("Gäller eventuellt #1002"); says new -> new case; no usable answer -> new case, the latest open case offered.
//
// Never a guess into a won case: only a verified signal reaches one, and won cases are never offered as merge.
// Every route the classifier decided, every uncertain one, every message that concerns several cases and every route
// into a won case is manualOnly: its draft is never sent automatically.

import { stripQuoted } from './mail-quote.ts';
import { requestSentences } from './whatsapp-reply-policy.ts';

export type CaseKind = 'huvud' | 'tillagg' | 'uppfoljning';
export type CaseRelation = 'foljdfraga' | 'andring' | 'ny_forfragan';
export const CASE_RELATIONS: readonly CaseRelation[] = ['foljdfraga', 'andring', 'ny_forfragan'];

/** The company's latest delivered message in the conversation and the cases it covered (the thread where the reply was
 * stored, first, plus any cases linked via case_message_links to the customer message that preceded it). */
export interface LatestCompanyMessage {
  text: string;
  caseIds: readonly string[];
  /** ISO timestamp (sent_at / created_at) of the company message, when known. */
  sentAt?: string | null;
}

/** Verified signals from a channel adapter. caseId: a case the message replies to (email: In-Reply-To/References
 * pointing at a message of that thread; WhatsApp: the chat's current case); repliedToCompany: that message was one the
 * company sent; quoteNumbers: quote numbers written in the text (only those that belong to one of this customer's
 * cases count); chat: the channel's chat is the conversation, so every case the adapter gives belongs to it. */
export interface CaseSignals {
  caseId?: string | null;
  repliedToCompany?: boolean;
  quoteNumbers?: readonly string[];
  chat?: boolean;
}

/** One of the customer's cases (a thread of the adapter's channel). quoteNrs oldest version first. */
export interface CustomerCase {
  id: string;
  status: string;
  quoteNrs: readonly string[];
  completed: boolean;
  lastActivity: string | null;
  kind: CaseKind;
  parentId?: string | null;
  job?: string | null;
  /** case_conversations.conversation_id; null or absent: a conversation of its own (its key is its id). */
  conversation?: string | null;
  /** A quote was sent and the customer has not answered it (sent_quotes without a decision, or 'skickad'/'oppnad'). */
  quoteOpen?: boolean;
  /** The craftsman already asked whether this existing job belongs in the parent's quote. */
  choiceState?: 'vantar' | 'fraga' | 'eget' | null;
}

/** One entry of a classifier answer that case-classify.ts accepted: a case id from the list it was shown, or 'new';
 * evidence are verbatim parts of the stored message text. */
export interface CaseAnswer {
  caseId: string;
  relation: CaseRelation;
  separate: boolean;
  evidence: readonly string[];
}

export type CaseBasis = 'reply_to_company' | 'mail_thread' | 'quote_number' | 'chat' | 'none';

export interface CaseRoute {
  /** join / keep_status: store in `target` (estim_case_receive). new: create a thread with the receive function. */
  mode: 'join' | 'keep_status' | 'new';
  /** join / keep_status: the receiving thread. new: the parent ('tillagg') or the earlier job ('uppfoljning'); null for 'huvud'. */
  target: string | null;
  /** The kind recorded for a new thread (estim_case_route); for join / keep_status the receiving case's own kind. */
  kind: CaseKind;
  routedBy: 'rule' | 'ai';
  confidence: number;
  /** new only: the case offered on the existing "Slå ihop tråd" card (threads.suggested_merge_thread_id). */
  suggestMerge?: string;
  /** The draft is never sent automatically. */
  manualOnly: boolean;
  basis: CaseBasis;
}

/** Where a message goes and what else is recorded for it. */
export interface CasePlan {
  /** The primary case: where the message is stored. */
  route: CaseRoute;
  /** Other cases the message concerns (estim_case_link_message with these words, and an AI job each). */
  links: { caseId: string; evidence: string[] }[];
  /** The case whose conversation every case of the plan belongs to: a new case joins it
   * (estim_case_conversation_join). null: no conversation is recorded (no signal, or the SQL is missing). */
  conversationAnchor: string | null;
  /** Existing cases of the plan not yet recorded in the anchor's conversation (a chat's older threads); joined first. */
  joins: string[];
  /** A new job after a sent, unanswered quote: estim_case_choice_open(new case, this case). */
  choiceParent: string | null;
  /** Part of the answer was rejected or could not be placed: a person checks. */
  unplaced: boolean;
}

/** Confidence recorded when the classifier decided; a rule is 1, a fallback without a usable answer 0.5. */
export const AI_CONFIDENCE = 0.8;
export const FALLBACK_CONFIDENCE = 0.5;
/** At most this many cases are shown to the classifier (latest activity first). */
export const MAX_CLASSIFIER_CASES = 10;

const won = (c: CustomerCase): boolean => c.status === 'vunnen' && !c.completed;
const open = (c: CustomerCase): boolean => !c.completed && c.status !== 'vunnen' && c.status !== 'stangd';
const byActivity = (a: CustomerCase, b: CustomerCase): number => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '');
/** The conversation key of a case: its recorded conversation, else its own id. */
export const conversationKey = (c: CustomerCase): string => c.conversation ?? c.id;

// "#1002", "offert 1002", "offerten nr 1002", "offertnummer: 1002", "Offert #1002". A bare number never counts.
const QUOTE_NR = /(?:#\s?|\boffert(?:en|nummer|nr)?\.?\s*(?:nr\.?|nummer)?\s*[:#]?\s*)(\d{3,9})(?!\d)/gi;

/** Quote numbers written in a message, in order, without repeats. Code still checks they belong to the customer. */
export function quoteNumbersIn(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(QUOTE_NR)) if (!out.includes(match[1]!)) out.push(match[1]!);
  return out;
}

/** The case a verified signal points at, or null: the replied-to case first, then a quote number that belongs to
 * exactly one of the customer's cases (a number shared by two cases, or numbers of two cases, is no signal). */
export function caseAnchor(signals: CaseSignals, cases: readonly CustomerCase[]): { anchor: CustomerCase; basis: CaseBasis } | null {
  const replied = signals.caseId ? cases.find(c => c.id === signals.caseId) : undefined;
  if (replied) return { anchor: replied, basis: signals.chat ? 'chat' : signals.repliedToCompany ? 'reply_to_company' : 'mail_thread' };
  const numbers = new Set(signals.quoteNumbers ?? []);
  if (!numbers.size) return null;
  const hits = cases.filter(c => c.quoteNrs.some(nr => numbers.has(nr)));
  return hits.length === 1 ? { anchor: hits[0]!, basis: 'quote_number' } : null;
}

/** The anchor's conversation (the anchor included), or [] without a signal. `conversations` false: the SQL is
 * missing, so the conversation is the anchor alone. */
export function conversationCases(signals: CaseSignals, cases: readonly CustomerCase[], conversations = true): CustomerCase[] {
  const found = caseAnchor(signals, cases);
  if (!found) return [];
  if (!conversations) return [found.anchor];
  if (signals.chat && found.basis === 'chat') return [...cases];
  const key = conversationKey(found.anchor);
  return cases.filter(c => conversationKey(c) === key);
}

/** The cases the classifier is asked about, or [] when no answer can change the route (then no model call): with a
 * signal every open or won case of the conversation, without one the customer's open cases; latest first. */
export function classifierCases(signals: CaseSignals, cases: readonly CustomerCase[], conversations = true): CustomerCase[] {
  const found = caseAnchor(signals, cases);
  const pool = found ? conversationCases(signals, cases, conversations).filter(c => open(c) || won(c)) : cases.filter(open);
  return pool.sort(byActivity).slice(0, MAX_CLASSIFIER_CASES);
}

/* ---------- Short replies without job words: follow the conversation's latest context ---------- */

const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200D|\uFE0F|\u20E3/gu;
const EMOTICON = /(?:^|\s)[:;=]-?[)(DPp]+(?=\s|$)/g;
const PURE_CONFIRM_EMOJI = /^[👍👌✅🙏\s\uFE0F\u200D\p{Emoji_Modifier}]+$/u;
const GREETING = /^(?:hej hej|hejsan|hallå|god morgon|godmorgon|god kväll|tjena|hej)(?:\s+\p{Lu}[\p{L}-]*)?\s*[,!.:\n]+\s*/iu;
const CLOSING = /(?:^|[\s,.!])(?:mvh|m\.v\.h\.?|med vänliga hälsningar|med vänlig hälsning|vänliga hälsningar|vänlig hälsning|bästa hälsningar|varma hälsningar|hälsningar|kram|skickat från min|sent from my)(?![\p{L}])/iu;
const SLASH_NAME = /(?:^|\s)\/{1,2}\s*\p{L}[\p{L}\s.-]{0,40}$/u;
const SENT_FROM = /^[ \t]*(?:skickat från min|sent from my)[^\n]*$/gim;
const WELL_WISHES = /(?<![\p{L}])ha (?:det|en) (?:så )?(?:bra|gott|fin|fint|trevlig|skön|härlig)(?: (?:dag|kväll|helg|vecka|jul|sommar))?(?![\p{L}])/giu;
const SIGNATURE_LOWERCASE = new Set(['ab', 'hb', 'kb', 'as', 'aps', 'och', 'av', 'för', 'i', 'på', 'via']);
const SIGNATURE_ADDRESS = /^\S+@\S+$|^(?:www\.|https?:\/\/)\S+$/i;

const signatureLine = (line: string): boolean => line.split(/\s+/).every(w =>
  SIGNATURE_ADDRESS.test(w) || SIGNATURE_LOWERCASE.has(w.toLocaleLowerCase('sv')) || !/\p{L}/u.test(w)
  || w.charAt(0) === w.charAt(0).toLocaleUpperCase('sv'),
);

function signatureTailOk(tail: string): boolean {
  if (/[?？\d]/u.test(tail)) return false;
  const body = tail.replace(SENT_FROM, ' ').replace(CLOSING, ' ').replace(WELL_WISHES, ' ');
  const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
  return lines.length <= 6 && lines.every(l => l.split(/\s+/).length <= 8 && signatureLine(l));
}

// Core words that carry a short reply (affirmation, confirmation, thanks, refusal, or plain scheduling acceptance).
const SHORT_CORE = new Set([
  'ja', 'japp', 'jajamän', 'jajamen', 'yes', 'yep', 'absolut', 'självklart', 'visst', 'givetvis', 'gärna',
  'kör', 'tagen', 'deal', 'beställt', 'godkänner', 'godkänt', 'accepterar', 'bekräftar', 'stämmer', 'precis', 'exakt', 'rätt', 'klart',
  'ok', 'okej', 'okay', 'oki', 'perfekt', 'toppen', 'kanon', 'kanonbra', 'utmärkt', 'super', 'superbra', 'jättebra', 'toppenbra',
  'bra', 'fint', 'finfint', 'strålande', 'härligt', 'underbart', 'fantastiskt', 'grymt', 'kalas', 'skönt', 'schysst', 'trevligt', 'kul',
  'uppfattat', 'noterat', 'låter', 'funkar', 'fungerar', 'passar',
  'tack', 'tackar', 'jättetack', 'tusentack', 'tacksam', 'tacksamma', 'uppskattat',
  'nej', 'nä', 'avvaktar', 'väntar', 'behövs', 'hoppar', 'skippar', 'struntar',
]);

// Plain supporting words that may appear alongside SHORT_CORE in a short reply without naming any job, item or change.
const SHORT_FILLER = new Set([
  'det', 'detta', 'den', 'de', 'dem', 'båda', 'bägge', 'allt', 'alla',
  'jag', 'vi', 'ni', 'du', 'er', 'ert', 'era', 'din', 'ditt', 'dina', 'dig', 'mig', 'oss',
  'har', 'är', 'blir', 'kan', 'ska', 'gör', 'går', 'tar', 'ser', 'fram', 'emot', 'mot', 'höra', 'ses', 'hörs', 'ha',
  'på', 'i', 'för', 'med', 'av', 'från', 'igång', 'då', 'nu', 'här', 'där', 'så', 'helt', 'just', 'bara', 'en', 'ett', 'och', 'som', 'att',
  'inte', 'ej', 'tyvärr', 'ju', 'nog', 'väl', 'redan', 'igen',
  'stort', 'tusen', 'varmt', 'hjärtligt', 'mycket', 'jättemycket', 'väldigt', 'snällt', 'gott',
  'svar', 'svaret', 'svaren', 'besked', 'beskedet', 'info', 'infon', 'hjälp', 'hjälpen', 'återkoppling', 'återkopplingen', 'snabbt', 'snabb',
  'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag', 'idag', 'imorgon', 'förmiddag', 'eftermiddag', 'dag', 'kväll', 'helg', 'vecka',
  'hej', 'hejsan', 'hallå', 'tjena', 'hejdå',
]);

const VERB_FIRST_Q = new Set(['är', 'låter', 'går', 'passar', 'kan', 'ska', 'har']);
const SUBJ_AFTER_VERB = new Set(['det', 'ni', 'du', 'vi']);
const SHORT_REPLY_MAX_WORDS = 12;

/**
 * True when `text` is a short reply without job words (e.g. "Ja, kör", "Okej", "Tack, det låter bra", "Ja, det har vi",
 * "Tisdag passar bra", "👍"). Any word outside the allowlist (job nouns, rooms, items, "men", "också", "ändra", "lägga",
 * "vill", "offert", etc.), any digit, quote number or question mark returns false.
 */
export function isShortReplyWithoutJobWords(text: string): boolean {
  const normalized = text.replace(/\r\n?/g, '\n');
  const unquoted = stripQuoted(normalized);
  if (!unquoted || quoteNumbersIn(unquoted).length > 0) return false;
  const cut = unquoted.search(CLOSING);
  if (cut >= 0 && !signatureTailOk(unquoted.slice(cut))) return false;
  const main = (cut >= 0 ? unquoted.slice(0, cut) : unquoted).trim().replace(SLASH_NAME, '').replace(GREETING, '').replace(WELL_WISHES, ' ');
  if (!main || /[?？\d]/u.test(main)) return false;
  const withoutEmoji = main.replace(EMOJI, ' ').replace(EMOTICON, ' ');
  const words = withoutEmoji.toLocaleLowerCase('sv').match(/\p{L}+/gu) ?? [];
  if (!words.length) return PURE_CONFIRM_EMOJI.test(main.trim());
  if (words.length > SHORT_REPLY_MAX_WORDS) return false;
  if (VERB_FIRST_Q.has(words[0]!) && SUBJ_AFTER_VERB.has(words[1] ?? '')) return false;
  if (words.some(w => !SHORT_CORE.has(w) && !SHORT_FILLER.has(w))) return false;
  return words.some(w => SHORT_CORE.has(w));
}

/** A verbatim, non-empty substring of `raw` (at most 500 chars) representing the short reply, for estim_case_link_message. */
export function shortReplyExcerpt(raw: string): string | null {
  const stripped = stripQuoted(raw).trim().slice(0, 500);
  if (stripped && raw.includes(stripped)) return stripped;
  const firstLine = raw.split(/\r?\n/).map(l => l.trim()).find(Boolean)?.slice(0, 500) ?? '';
  if (firstLine && raw.includes(firstLine)) return firstLine;
  const trimmed = raw.trim().slice(0, 500);
  return trimmed && raw.includes(trimmed) ? trimmed : null;
}

// Generic invitations in a company reply are not questions the customer's short reply answers.
const COMPANY_INVITATION = /(?:(?:har|om) (?:du|ni) (?:några |fler |andra |ytterligare )?(?:frågor|funderingar))|(?:hör (?:gärna )?av (?:dig|er))|(?:tveka inte)/iu;

/** Question or request sentences in the company's latest message, excluding generic invitations. */
export function companyQuestions(text: string): string[] {
  return requestSentences(text).filter(s => !COMPANY_INVITATION.test(s));
}

const GENERIC_JOB_WORDS = new Set([
  'offert', 'offerten', 'förfrågan', 'epost', 'mejl', 'mail', 'ärende', 'ärendet', 'jobb', 'jobbet', 'arbete', 'arbetet',
  'projekt', 'projektet', 'installation', 'montering', 'byte', 'byta', 'renovering', 'renovera', 'service', 'hjälp',
  'fråga', 'svar', 'hemma', 'huset', 'villan', 'lägenhet', 'lägenheten', 'fastighet', 'fastigheten', 'nytt', 'nya',
  'separat', 'tillägg', 'extra', 'efter', 'inför', 'gällande', 'angående', 'med', 'och', 'eller', 'för', 'till', 'från',
]);

const jobWords = (job: string | null | undefined): string[] =>
  [...new Set((job ?? '').toLocaleLowerCase('sv').match(/\p{L}{4,}/gu) ?? [])].filter(w => !GENERIC_JOB_WORDS.has(w));

const stemMatch = (a: string, b: string): boolean => {
  if (a === b) return true;
  if (a.length >= 5 && b.startsWith(a)) return true;
  if (b.length >= 5 && a.startsWith(b)) return true;
  const strip = (s: string) => s.replace(/(?:arna|erna|orna|heten|ande|ende|ing|en|et|na|ar|er|or|n|t|s)$/u, '');
  const sa = strip(a), sb = strip(b);
  return sa.length >= 4 && sb.length >= 4 && (sa === sb || sa.startsWith(sb) || sb.startsWith(sa));
};

/**
 * Which of `covered` the company's question sentences specifically name (by quote number or a job word unique to that
 * case among `covered`). Empty when the question names none (or only shared words).
 */
export function questionTargetCases(questions: readonly string[], covered: readonly CustomerCase[]): CustomerCase[] {
  if (!questions.length || covered.length < 2) return [];
  const qText = questions.join(' ');
  const qNrs = new Set(quoteNumbersIn(qText));
  const qWords = (qText.toLocaleLowerCase('sv').match(/\p{L}{4,}/gu) ?? []);
  const wordsPerCase = covered.map(c => jobWords(c.job));
  return covered.filter((c, i) => {
    if (c.quoteNrs.some(nr => qNrs.has(nr))) return true;
    const distinctive = wordsPerCase[i]!.filter(w =>
      !wordsPerCase.some((other, j) => j !== i && other.some(ow => stemMatch(w, ow))),
    );
    return distinctive.some(dw => qWords.some(qw => stemMatch(dw, qw)));
  });
}

/**
 * The company's latest message filtered to `shown` cases, or null when it covers none of them or when a shown case
 * outside it has activity strictly after `sentAt` (a newer job was discussed after that company message).
 */
export function activeCompanyMessage(
  latestCompany: LatestCompanyMessage | null | undefined,
  shown: readonly CustomerCase[],
): LatestCompanyMessage | null {
  if (!latestCompany || !latestCompany.text.trim()) return null;
  const shownIds = new Set(shown.map(c => c.id));
  const coveredIds = [...new Set(latestCompany.caseIds.filter(id => shownIds.has(id)))];
  if (!coveredIds.length) return null;
  if (latestCompany.sentAt) {
    const coveredSet = new Set(coveredIds);
    const newerOutside = shown.some(c => !coveredSet.has(c.id) && (c.lastActivity ?? '') > latestCompany.sentAt!);
    if (newerOutside) return null;
  }
  return { ...latestCompany, caseIds: coveredIds };
}

/** An answer entry the rules can use: 'new' only as a new job, a shown case only as a follow-up or change. */
function usableAnswers(answers: readonly CaseAnswer[] | null, shown: readonly CustomerCase[]): CaseAnswer[] {
  return (answers ?? []).filter(a => a.caseId === 'new'
    ? a.relation === 'ny_forfragan'
    : a.relation !== 'ny_forfragan' && shown.some(c => c.id === a.caseId));
}

const fresh = (rest: Partial<CaseRoute> & Pick<CaseRoute, 'routedBy' | 'confidence' | 'manualOnly' | 'basis'>): CaseRoute =>
  ({ mode: 'new', target: null, kind: 'huvud', ...rest });

type Target =
  | { type: 'case'; mode: 'join' | 'keep_status'; case: CustomerCase; evidence: string[] }
  | { type: 'new'; kind: CaseKind; target: string | null; choice: string | null; suggest: string | null; evidence: string[] };

const addWords = (into: string[], words: readonly string[]): void => {
  for (const w of words) if (!into.includes(w)) into.push(w);
};

/**
 * The plan for one incoming message. `answers` is null when the classifier was not asked or failed; `rejected` counts
 * the entries code refused (case-classify.ts). `conversations` false: docs/channels/case-conversations.sql is not
 * applied, so nothing is linked or joined and a new job is offered as merge, as before.
 */
export function planCase(
  signals: CaseSignals,
  cases: readonly CustomerCase[],
  answers: readonly CaseAnswer[] | null,
  opts: { rejected?: number; conversations?: boolean; messageText?: string; latestCompany?: LatestCompanyMessage | null } = {},
): CasePlan {
  const sql = opts.conversations !== false;
  const found = caseAnchor(signals, cases);
  const shown = classifierCases(signals, cases, sql);
  const usable = usableAnswers(answers, shown);
  let unplaced = (opts.rejected ?? 0) > 0 || usable.length < (answers?.length ?? 0);

  if (!found) {
    // No signal: a conversation of its own; the classifier may only offer an open case as merge (first entry).
    const first = usable[0] ?? null;
    let route: CaseRoute;
    if (!shown.length) route = fresh({ routedBy: 'rule', confidence: 1, manualOnly: false, basis: 'none' });
    else if (first && first.caseId !== 'new') route = fresh({ routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, suggestMerge: first.caseId, basis: 'none' });
    else if (first) route = fresh({ routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, basis: 'none' });
    else route = fresh({ routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true, suggestMerge: shown[0]!.id, basis: 'none' });
    return { route, links: [], conversationAnchor: null, joins: [], choiceParent: null, unplaced };
  }

  const { anchor, basis } = found;
  const conversationAnchor = sql ? anchor.id : null;
  const plan = (route: CaseRoute, rest: Partial<CasePlan> = {}): CasePlan => {
    const links = rest.links ?? [];
    const choiceParent = rest.choiceParent ?? null;
    // Cases of the plan that are not yet recorded in the anchor's conversation (only a chat has such cases).
    const involved = [route.mode === 'new' ? null : route.target, ...links.map(l => l.caseId), choiceParent];
    const joins = conversationAnchor
      ? [...new Set(involved.filter((id): id is string => Boolean(id) && id !== anchor.id))]
        .filter(id => { const c = cases.find(x => x.id === id); return c ? conversationKey(c) !== conversationKey(anchor) : false; })
      : [];
    return { route, links, conversationAnchor, joins, choiceParent, unplaced: rest.unplaced ?? unplaced };
  };

  // Choosing a separate quote is not requesting another job. Keep the answer in the existing case while a
  // person confirms the choice. Only an explicit answer and one recently asked case qualify; ambiguous or
  // conflicting classifier entries remain manual rather than silently creating another quote.
  if (sql && opts.messageText) {
    const active = activeCompanyMessage(opts.latestCompany, shown);
    const waiting = shown.filter(c => c.choiceState === 'fraga' && active?.caseIds.includes(c.id));
    const choiceAnswer = /(?:^|[.!?\n]\s*)(?:ja[, ]+)?(?:den|det|denna|detta|jobbet)\s+(?:(?:kan|vill|ska)\s+(?:vi|ni|jag)\s+)?(?:kan\s+)?(?:läggas?|lägga|bli|vara|gå|tas?)\s+(?:till\s+|med\s+)?(?:i\s+|som\s+|på\s+)?(?:en\s+)?(?:egen|separat|samma)\s+offert\s*[.!?]?(?=\s*$|\s*\n)/iu;
    const customerText = stripQuoted(opts.messageText);
    // A choice substring alone cannot override evidence of new work. The only additional text code can safely
    // recognise here is a bare measurement answer; anything else stays with the classifier's existing route.
    const remainder = customerText.replace(choiceAnswer, ' ').trim();
    const measurementWords = new Set(['ca', 'cirka', 'ungefär', 'meter', 'm', 'cm', 'mm', 'hög', 'högt', 'höjd',
      'bred', 'brett', 'bredd', 'lång', 'långt', 'längd', 'diameter', 'omkrets', 'och', 'i', 'är', 'den', 'det',
      'ett', 'en', 'två', 'tre', 'fyra', 'fem', 'sex', 'sju', 'åtta', 'nio', 'tio']);
    const remainingWords = remainder.toLocaleLowerCase('sv').match(/\p{L}+/gu) ?? [];
    const onlyMeasurement = /\d/u.test(remainder) && /\b(?:meter|cm|mm|höjd|bredd|längd|diameter|omkrets|m)\b/iu.test(remainder)
      && remainingWords.every(word => measurementWords.has(word));
    if (waiting.length === 1 && usable.length <= 1 && (!remainder || onlyMeasurement) && choiceAnswer.test(customerText)) {
      const target = waiting[0]!;
      const conflict = usable.some(a => a.caseId !== target.id);
      return plan({ mode: 'join', target: target.id, kind: target.kind, routedBy: 'rule', confidence: 1,
        manualOnly: true, basis }, { unplaced: unplaced || conflict });
    }
  }

  // Short replies without job words ("Ja, kör", "Okej", "Tack, det låter bra") follow the conversation's latest
  // context: the case(s) the company's latest message covered (or the single one the company asked a question about),
  // never an older job after a newer one was discussed.
  if (shown.length && opts.messageText && isShortReplyWithoutJobWords(opts.messageText)) {
    const active = activeCompanyMessage(opts.latestCompany, shown);
    let selected: CustomerCase[];
    let narrowedByAi = false;
    if (active) {
      const covered = active.caseIds.map(id => shown.find(c => c.id === id)).filter((c): c is CustomerCase => c !== undefined);
      if (covered.length <= 1) {
        selected = covered;
      } else {
        const questions = companyQuestions(active.text);
        if (questions.length > 0) {
          const coveredIds = new Set(covered.map(c => c.id));
          const classifierInCovered: CustomerCase[] = [];
          for (const a of usable) {
            if (a.caseId === 'new' || !coveredIds.has(a.caseId) || classifierInCovered.some(c => c.id === a.caseId)) continue;
            classifierInCovered.push(covered.find(c => c.id === a.caseId)!);
          }
          const codeTargets = questionTargetCases(questions, covered);
          if (classifierInCovered.length >= 1 && classifierInCovered.length < covered.length) {
            selected = classifierInCovered;
            narrowedByAi = true;
          } else if (codeTargets.length >= 1 && codeTargets.length < covered.length) {
            selected = codeTargets;
          } else {
            selected = covered;
          }
        } else {
          selected = covered;
        }
      }
    } else {
      // No active company message (none yet, or stale before a newer case's activity): follow the latest case(s) in
      // `shown` (sorted latest activity first), never an older case.
      const latestActivity = shown[0]!.lastActivity ?? '';
      const newest = shown.filter(c => (c.lastActivity ?? '') === latestActivity);
      const newestIds = new Set(newest.map(c => c.id));
      const classifierInNewest: CustomerCase[] = [];
      for (const a of usable) {
        if (a.caseId === 'new' || !newestIds.has(a.caseId) || classifierInNewest.some(c => c.id === a.caseId)) continue;
        classifierInNewest.push(newest.find(c => c.id === a.caseId)!);
      }
      selected = classifierInNewest.length ? classifierInNewest : [shown[0]!];
    }

    const primary = selected[0]!;
    const others = selected.slice(1);
    const fallbackExcerpt = shortReplyExcerpt(opts.messageText) ?? opts.messageText.trim().slice(0, 500);
    const links = sql
      ? others.map(c => {
        const fromAi = usable.filter(a => a.caseId === c.id).flatMap(a => a.evidence);
        return { caseId: c.id, evidence: fromAi.length ? [...new Set(fromAi)] : [fallbackExcerpt] };
      })
      : [];
    const shortUnplaced = !sql && others.length > 0;
    const mode = won(primary) ? 'keep_status' : 'join';
    const several = links.length > 0;
    const routedBy = narrowedByAi ? 'ai' : 'rule';
    const confidence = narrowedByAi ? AI_CONFIDENCE : 1;
    const manualOnly = mode === 'keep_status' || several || narrowedByAi || primary.id !== anchor.id;
    return plan({ mode, target: primary.id, kind: primary.kind, routedBy, confidence, manualOnly, basis }, { links, unplaced: shortUnplaced });
  }

  if (!usable.length) {
    // No usable answer: as before, inside the conversation. Uncertain when the classifier could have chosen.
    const uncertain = shown.length > 0;
    if (anchor.completed) return plan(fresh({ kind: 'uppfoljning', target: anchor.id, routedBy: 'rule', confidence: 1, manualOnly: uncertain, basis }));
    if (anchor.status === 'stangd') return plan(fresh({ routedBy: 'rule', confidence: 1, manualOnly: uncertain, basis }));
    if (won(anchor)) return plan({ mode: 'keep_status', target: anchor.id, kind: anchor.kind, routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true, basis });
    return plan({ mode: 'join', target: anchor.id, kind: anchor.kind, routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true, basis });
  }

  // The open case a new job is weighed against: the anchor when it is open, else the conversation's latest open case.
  const openCase = open(anchor) ? anchor : shown.find(open) ?? null;
  const targets: Target[] = [];
  for (const a of usable) {
    const evidence = [...a.evidence];
    if (a.caseId === 'new') {
      if (openCase && !openCase.quoteOpen && !a.separate) targets.push({ type: 'case', mode: 'join', case: openCase, evidence });
      else if (openCase) {
        const choice = sql && openCase.quoteOpen ? openCase.id : null;
        targets.push({ type: 'new', kind: 'huvud', target: null, choice, suggest: sql ? null : openCase.id, evidence });
      } else targets.push({ type: 'new', kind: 'huvud', target: null, choice: null, suggest: null, evidence });
      continue;
    }
    const c = shown.find(x => x.id === a.caseId)!;
    if (won(c) && a.relation === 'andring') {
      // An add-on hangs on the won main case: a change to a won add-on is linked to its won parent when there is one.
      const parent = c.kind === 'tillagg' && c.parentId ? cases.find(x => x.id === c.parentId && won(x)) : undefined;
      targets.push({ type: 'new', kind: 'tillagg', target: (parent ?? c).id, choice: null, suggest: null, evidence });
    } else targets.push({ type: 'case', mode: won(c) ? 'keep_status' : 'join', case: c, evidence });
  }

  // One new case at most (the receive function creates it with the message); entries that need another are unplaced.
  const sig = (t: Extract<Target, { type: 'new' }>): string => `${t.kind}|${t.target}|${t.choice}|${t.suggest}`;
  const news = targets.filter((t): t is Extract<Target, { type: 'new' }> => t.type === 'new');
  const created: Extract<Target, { type: 'new' }> | null = news.length ? news[0]! : null;
  if (created) {
    for (const t of news.slice(1)) {
      if (sig(t) === sig(created)) addWords(created.evidence, t.evidence);
      else unplaced = true;
    }
  }
  const existing: Extract<Target, { type: 'case' }>[] = [];
  for (const t of targets) {
    if (t.type !== 'case') continue;
    const same = existing.find(e => e.case.id === t.case.id);
    if (same) addWords(same.evidence, t.evidence);
    else existing.push({ ...t, evidence: [...t.evidence] });
  }

  const primary: Target = created ?? existing[0]!;
  const others = existing.filter(e => e.case.id !== (primary.type === 'case' ? primary.case.id : null));
  const links = sql ? others.map(e => ({ caseId: e.case.id, evidence: e.evidence })) : [];
  if (!sql && others.length) unplaced = true;
  const several = links.length > 0;

  if (primary.type === 'new') {
    const route = fresh({
      kind: primary.kind, target: primary.target, routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, basis,
      ...(primary.suggest ? { suggestMerge: primary.suggest } : {}),
    });
    return plan(route, { links, choiceParent: primary.choice });
  }
  const c = primary.case;
  const byRule = c.id === anchor.id && !several;
  return plan({
    mode: primary.mode, target: c.id, kind: c.kind, routedBy: byRule ? 'rule' : 'ai', confidence: byRule ? 1 : AI_CONFIDENCE,
    manualOnly: primary.mode === 'keep_status' || !byRule, basis,
  }, { links });
}

/** The latest quote number of a case, for the draft notice. */
export function caseNumber(cases: readonly CustomerCase[], id: string | null | undefined): string | null {
  return cases.find(c => c.id === id)?.quoteNrs.at(-1) ?? null;
}

/** Shown when part of a message could not be placed in a case. */
export const CASE_UNPLACED_WARNING = 'En del av meddelandet kunde inte knytas till ett ärende, kontrollera';

/** The notice added to the draft so a person checks an uncertain route; null when the route needs none. */
export function caseRouteWarning(route: CaseRoute, cases: readonly CustomerCase[]): string | null {
  const ref = (id: string | null | undefined): string => {
    const nr = caseNumber(cases, id);
    return nr ? `#${nr}` : 'ett tidigare ärende';
  };
  if (route.suggestMerge) return `Gäller eventuellt ${ref(route.suggestMerge)}, kontrollera`;
  if (route.mode === 'new' && route.kind === 'tillagg') return `Sorterat som tillägg till ${ref(route.target)}, kontrollera`;
  if (route.mode === 'keep_status' && route.confidence < 1) return `Gäller eventuellt en ändring av ${ref(route.target)}, kontrollera`;
  return null;
}

/** Every notice for the primary case's draft, in order. */
export function casePlanWarnings(plan: CasePlan, cases: readonly CustomerCase[]): string[] {
  const out: string[] = [];
  const route = caseRouteWarning(plan.route, cases);
  if (route) out.push(route);
  if (plan.unplaced) out.push(CASE_UNPLACED_WARNING);
  return out;
}
