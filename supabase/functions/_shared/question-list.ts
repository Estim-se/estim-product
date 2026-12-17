// Saved question list (flag QUESTION_LIST, parts email and whatsapp; docs/feature-flags.md). One list per thread, kept
// in threads.interpretation.question_list and carried between interpretations by interpret-request. It replaces
// guessing from the conversation: every price-deciding question the interpretation raised is tracked as open, asked,
// answered, estimated, "does not know" or unanswered, so write-reply asks what is still open, reminds once without annoying the
// customer, never asks again what was answered, and the craftsman sees what is missing.
//
// Channel-independent and pure (no I/O): the same list serves email now and WhatsApp when its part is switched on.
// It reuses WhatsApp's own rules: requestSentences tells when the company asked a question, sameQuestion tells two
// questions apart. An answer counts only with a quote that code finds in a customer message.

import { NO_QUESTION_COUNT_RULE } from './questions-first.ts';
import { requestSentences, sameQuestion } from './whatsapp-reply-policy.ts';

/** 'uppskattat': the customer gave an estimate (a range or an unsure number); closed like an answer, never asked again. */
export type QuestionStatus = 'oppen' | 'stalld' | 'besvarad' | 'vet_inte' | 'obesvarad' | 'uppskattat';

export interface TrackedQuestion {
  id: string;
  text: string;
  status: QuestionStatus;
  /** How many company messages asked it. */
  asked: number;
  /** Time of the latest company message that asked it. */
  asked_at: string | null;
  /** The customer's words that answered it ('besvarad', 'vet_inte', 'uppskattat'), or a likely answer to confirm ('stalld'). */
  evidence: string | null;
  /** True when evidence is only a likely answer that the next reply should confirm. */
  likely: boolean;
  /** QUESTION_CONTROL: a person closed the question (status 'besvarad'); evidence is then the person's own answer, or null. */
  by?: 'person';
  /** QUESTION_CONTROL: a person removed the question; it is never asked and never shown. */
  removed?: boolean;
}

export interface QuestionList { items: TrackedQuestion[] }

export type ListMessage = { from: string; text: string; time?: string | null | undefined };

/** A question is asked at most this many times; after that the craftsman is told. */
export const MAX_ASKS = 2;
/**
 * Questions per reply in all, reminders included. Three when needed; two is enough when two decide the price. Without
 * the list write-reply keeps its limit of two, and one for the short variant.
 */
export const QUESTIONS_PER_REPLY = 3;
const MAX_ITEMS = 12;
const MAX_TEXT = 300;
const MAX_EVIDENCE = 300;

const COMPANY = new Set(['vv', 'ai']);
const norm = (text: string) => text.toLocaleLowerCase('sv').replace(/\s+/g, ' ').trim();
const timeOf = (m: ListMessage, i: number) => m.time ?? String(i).padStart(12, '0');

/** Reads a stored list defensively: anything malformed is dropped, never trusted. */
export function readQuestionList(value: unknown): QuestionList {
  const raw = value && typeof value === 'object' && Array.isArray((value as { items?: unknown }).items) ? (value as { items: unknown[] }).items : [];
  const statuses: QuestionStatus[] = ['oppen', 'stalld', 'besvarad', 'vet_inte', 'obesvarad', 'uppskattat'];
  const items: TrackedQuestion[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const q = r as Record<string, unknown>;
    if (typeof q['id'] !== 'string' || typeof q['text'] !== 'string' || !q['text'].trim()) continue;
    items.push({
      id: q['id'].slice(0, 20),
      text: q['text'].slice(0, MAX_TEXT),
      status: statuses.includes(q['status'] as QuestionStatus) ? q['status'] as QuestionStatus : 'oppen',
      asked: typeof q['asked'] === 'number' && q['asked'] >= 0 ? Math.floor(q['asked']) : 0,
      asked_at: typeof q['asked_at'] === 'string' ? q['asked_at'] : null,
      evidence: typeof q['evidence'] === 'string' ? q['evidence'].slice(0, MAX_EVIDENCE) : null,
      likely: q['likely'] === true,
      ...(q['by'] === 'person' ? { by: 'person' as const } : {}),
      ...(q['removed'] === true ? { removed: true } : {}),
    });
    if (items.length >= MAX_ITEMS) break;
  }
  return { items };
}

/** Adds the interpretation's new price-deciding questions; a question already on the list (any status) is not added again. */
export function mergeQuestions(list: QuestionList, followUps: readonly string[]): QuestionList {
  const items = [...list.items];
  let next = items.reduce((n, q) => Math.max(n, Number(q.id.replace(/^q/, '')) || 0), 0);
  for (const text of followUps) {
    const clean = typeof text === 'string' ? text.trim().slice(0, MAX_TEXT) : '';
    if (!clean || items.some(q => sameQuestion(clean, q.text) || sameQuestion(q.text, clean))) continue;
    if (items.length >= MAX_ITEMS) break;
    next += 1;
    items.push({ id: `q${next}`, text: clean, status: 'oppen', asked: 0, asked_at: null, evidence: null, likely: false });
  }
  return { items };
}

/** Counts, from the conversation itself, how often and when the company asked each question. */
export function markAsked(list: QuestionList, messages: readonly ListMessage[]): QuestionList {
  return {
    items: list.items.map(q => {
      let asked = 0;
      let at: string | null = null;
      messages.forEach((m, i) => {
        if (!COMPANY.has(m.from)) return;
        if (requestSentences(m.text).some(s => sameQuestion(s, q.text) || sameQuestion(q.text, s))) { asked += 1; at = timeOf(m, i); }
      });
      const status: QuestionStatus = q.status === 'oppen' && asked > 0 ? 'stalld' : q.status;
      return { ...q, asked, asked_at: at, status };
    }),
  };
}

/** What the model calls an answer. 'uppskattning' becomes the list status 'uppskattat'; the others keep their name. */
export type AnswerStatus = 'besvarad' | 'vet_inte' | 'trolig' | 'uppskattning';

export interface QuestionAnswer { question_id: string; status: AnswerStatus; evidence: string }

const ANSWER_STATUSES: AnswerStatus[] = ['besvarad', 'vet_inte', 'trolig', 'uppskattning'];

/**
 * Applies the model's answers. Each needs the customer's own words: the quote must appear in a customer message (after
 * the question was first asked, when it was asked). 'trolig' keeps the question open but lets the next reply confirm it.
 * 'uppskattning' (a range or an unsure number) closes the question as 'uppskattat'; without a digit in the quote it is
 * only a likely answer. Anything else is ignored, so a model can never mark a question answered on its own say.
 */
export function applyAnswers(list: QuestionList, answers: readonly QuestionAnswer[], messages: readonly ListMessage[]): QuestionList {
  return {
    items: list.items.map(q => {
      if (q.status === 'besvarad' || q.status === 'vet_inte' || q.status === 'uppskattat') return q;
      const a = answers.find(x => x && x.question_id === q.id);
      const quote = a && typeof a.evidence === 'string' ? norm(a.evidence) : '';
      if (!a || quote.length < 2 || !ANSWER_STATUSES.includes(a.status)) return q;
      const found = messages.some((m, i) => m.from === 'kund' && (!q.asked_at || timeOf(m, i) > firstAsk(q, messages)) && norm(m.text).includes(quote));
      if (!found) return q;
      const evidence = a.evidence.trim().slice(0, MAX_EVIDENCE);
      const kind: AnswerStatus = a.status === 'uppskattning' && !/\d/u.test(evidence) ? 'trolig' : a.status;
      return kind === 'trolig' ? { ...q, evidence, likely: true } : { ...q, status: kind === 'uppskattning' ? 'uppskattat' : kind, evidence, likely: false };
    }),
  };
}

function firstAsk(q: TrackedQuestion, messages: readonly ListMessage[]): string {
  let first = '';
  messages.forEach((m, i) => {
    if (!first && COMPANY.has(m.from) && requestSentences(m.text).some(s => sameQuestion(s, q.text) || sameQuestion(q.text, s))) first = timeOf(m, i);
  });
  return first;
}

/** True when the customer has written after the question was last asked. */
function customerWroteSince(q: TrackedQuestion, messages: readonly ListMessage[]): boolean {
  return Boolean(q.asked_at) && messages.some((m, i) => m.from === 'kund' && timeOf(m, i) > q.asked_at!);
}

/**
 * Marks questions asked MAX_ASKS times that the customer still left unanswered after writing again. One the customer
 * met with only a likely answer is an estimate instead: closed like an answer, never "not answered".
 */
export function settleUnanswered(list: QuestionList, messages: readonly ListMessage[]): QuestionList {
  return {
    items: list.items.map(q => {
      if (q.status !== 'stalld' || q.asked < MAX_ASKS || !customerWroteSince(q, messages)) return q;
      return q.likely && q.evidence ? { ...q, status: 'uppskattat', likely: false } : { ...q, status: 'obesvarad' };
    }),
  };
}

/** One step for interpret-request: add new questions, count asks, apply answers, settle unanswered ones. */
export function updateQuestionList(stored: unknown, followUps: readonly string[], answers: readonly QuestionAnswer[], messages: readonly ListMessage[]): QuestionList {
  const merged = markAsked(mergeQuestions(readQuestionList(stored), followUps), messages);
  return settleUnanswered(applyAnswers(merged, answers, messages), messages);
}

const CLOSED_STATUSES: QuestionStatus[] = ['besvarad', 'uppskattat', 'vet_inte', 'obesvarad'];

export interface ReplyPlan {
  /** Never asked: may be asked now. */
  ask: TrackedQuestion[];
  /** Asked once, the customer wrote since without answering: remind once, gently. */
  remind: TrackedQuestion[];
  /** Answered, an estimate, "does not know" or unanswered after two asks: never asked again. */
  closed: TrackedQuestion[];
  /** Asked, the customer has not written since: wait. */
  waiting: TrackedQuestion[];
}

/** What this reply may do with the list, at most QUESTIONS_PER_REPLY questions in all (reminders first). */
export function replyPlan(list: QuestionList, messages: readonly ListMessage[]): ReplyPlan {
  const remind = list.items.filter(q => q.status === 'stalld' && q.asked < MAX_ASKS && customerWroteSince(q, messages)).slice(0, QUESTIONS_PER_REPLY);
  const ask = list.items.filter(q => q.status === 'oppen').slice(0, Math.max(0, QUESTIONS_PER_REPLY - remind.length));
  const closed = list.items.filter(q => CLOSED_STATUSES.includes(q.status));
  const waiting = list.items.filter(q => q.status === 'stalld' && !remind.includes(q));
  return { ask, remind, closed, waiting };
}

/** QUESTION_CONTROL: what a person may choose for the next reply while questions remain. */
export type QuestionMode = 'ask' | 'price';

/**
 * "Fråga kunden igen": the list this one reply is planned from. A question settled as unanswered may be asked once
 * more (as a gentle reminder); questions a person or the customer closed stay closed.
 */
export function askAgainList(list: QuestionList): QuestionList {
  return { items: list.items.map(q => q.status === 'obesvarad' ? { ...q, status: 'stalld' as const, asked: Math.min(q.asked, MAX_ASKS - 1) } : q) };
}

/** "Skicka offerten ändå": the line that replaces the list's block, so the reply asks nothing and gives the price. */
export const PRICE_ANYWAY_LINE = 'FRÅGELISTA: Hantverkaren har valt att ge pris nu. Ställ inga prisavgörande följdfrågor i det här svaret.';

/** True when nothing is left to ask or wait for: every question is answered, estimated, unknown or settled as unanswered. */
export function questionsDone(list: QuestionList): boolean {
  return list.items.every(q => CLOSED_STATUSES.includes(q.status));
}

const UNANSWERED_NOTICE_PREFIX = 'Kunden har inte svarat på: ';
const UNKNOWN_NOTICE_PREFIX = 'Kunden vet inte: ';
const ESTIMATE_NOTICE_PREFIX = 'Kunden har angett en uppskattning: ';

/** What the craftsman needs to know, shown above the draft. */
export function craftsmanNotices(list: QuestionList): string[] {
  return list.items.flatMap(q => q.status === 'obesvarad' ? [`${UNANSWERED_NOTICE_PREFIX}${q.text} (frågat ${q.asked} gånger)`]
    : q.status === 'vet_inte' ? [`${UNKNOWN_NOTICE_PREFIX}${q.text}`]
    : q.status === 'uppskattat' ? [`${ESTIMATE_NOTICE_PREFIX}${q.text}${q.evidence ? ` ("${q.evidence}")` : ''}`] : []);
}

/** True for an informational notice from the question list (shown to the craftsman, not a broken reply rule). */
export function isCraftsmanNotice(warning: string): boolean {
  return [UNANSWERED_NOTICE_PREFIX, UNKNOWN_NOTICE_PREFIX, ESTIMATE_NOTICE_PREFIX].some(prefix => warning.startsWith(prefix));
}

/** Filters out informational question-list notices so only broken reply rules count toward needs_review. */
export function withoutCraftsmanNotices(warnings: readonly string[]): string[] {
  return warnings.filter(w => !isCraftsmanNotice(w));
}

/** The block write-reply gives the model in place of the follow-up questions (and, for WhatsApp, the earlier questions). */
export function questionListBlock(list: QuestionList, messages: readonly ListMessage[]): string {
  const plan = replyPlan(list, messages);
  const lines = ['FRÅGELISTA (koden håller reda på frågorna; följ den):'];
  if (plan.remind.length) {
    lines.push('PÅMINN EN GÅNG (kunden har skrivit men inte svarat):');
    for (const q of plan.remind) lines.push(q.likely && q.evidence
      ? `- ${q.text} Bekräfta det troliga svaret: "Jag tolkar det som att ${q.evidence}, stämmer det?"`
      : `- ${q.text} Formulera: "Jag kan ha missat att det besvarats, men hur var det med …?"`);
  }
  if (plan.ask.length) {
    lines.push('FRÅGA NU (ställd för första gången):');
    for (const q of plan.ask) lines.push(`- ${q.text}`);
  }
  if (plan.waiting.length) {
    lines.push('VÄNTAR PÅ SVAR (fråga inte igen nu):');
    for (const q of plan.waiting) lines.push(`- ${q.text}`);
  }
  if (plan.closed.length) {
    lines.push('KLART (fråga aldrig igen):');
    for (const q of plan.closed) lines.push(`- ${q.text} (${q.removed ? 'hantverkaren har tagit bort frågan' : q.by === 'person' ? (q.evidence ? `hantverkaren har själv svarat: "${q.evidence}"; använd det, men säg inte att kunden sagt det` : 'hantverkaren har markerat den som besvarad') : q.status === 'besvarad' ? 'besvarad' : q.status === 'vet_inte' ? 'kunden vet inte'
      : q.status === 'uppskattat' ? `kunden har angett en uppskattning: "${q.evidence ?? ''}"` : 'obesvarad, hantverkaren tar det'})`);
    if (plan.closed.some(q => q.status === 'uppskattat')) lines.push('Uppskattningar är kundens svar: fråga inte om dem igen, men säg gärna vad priset bygger på (t.ex. "Vi räknar med 6 vägguttag").');
  }
  if (!plan.ask.length && !plan.remind.length) lines.push('Ställ inga prisavgörande följdfrågor i det här svaret.');
  lines.push(NO_QUESTION_COUNT_RULE);
  lines.push(`Högst ${QUESTIONS_PER_REPLY} frågor totalt, helst två om det räcker. Säg aldrig att kunden inte svarat, och skriv inte "som jag frågade", "igen" eller "påminner".`);
  return lines.join('\n');
}

const NAGGING = /du har inte svarat|du svarade inte|som jag (?:frågade|skrev)|jag frågar igen|frågar igen|påminner|påminnelse|återigen/i;

/** write-reply's check: a reminder must not make the customer feel told off. */
export function reminderProblems(text: string): string[] {
  return NAGGING.test(text) ? ['Frågelistan: påminn vänligt utan att säga att kunden inte svarat'] : [];
}

// A number or count word directly before a plural of "saker", "frågor", "följdfrågor" or "punkter", with room for one
// word in between ("två prisavgörande frågor"). A singular ("en fråga") is true whatever comes later, and a quantity
// the company asks the customer about ("Hur många uttag gäller det?") is not a count of the reply's own questions.
const COUNTED_QUESTIONS = /(?<![\p{L}\d])(?:\d+|två|tre|fyra|fem|flera|ett par|några)(?:\s+[\p{L}-]+)?\s+(?:saker|frågor|följdfrågor|punkter)(?![\p{L}])/iu;

/** write-reply's check: the reply never says how many questions or things it asks (NO_QUESTION_COUNT_RULE). */
export function countedQuestionsProblems(text: string): string[] {
  return COUNTED_QUESTIONS.test(text) ? ['Frågelistan: säg inte hur många frågor eller saker det gäller'] : [];
}

/** Questions the reply asks that the list says must not be asked again (answered, unknown, unanswered or waiting). */
export function repeatedQuestionProblems(text: string, list: QuestionList, messages: readonly ListMessage[]): string[] {
  const plan = replyPlan(list, messages);
  const blocked = [...plan.closed, ...plan.waiting];
  const asked = requestSentences(text);
  return asked.some(s => blocked.some(q => sameQuestion(s, q.text) || sameQuestion(q.text, s)))
    ? ['Frågelistan: fråga inte igen om något som är besvarat eller väntar på svar'] : [];
}

/** Tool field interpret-request adds while the list is on: which listed questions the customer's messages answer. */
export const QUESTION_ANSWERS_FIELD = 'question_answers';

export function withQuestionAnswers<T extends { input_schema: Record<string, unknown> }>(tool: T): T {
  const properties = (tool.input_schema['properties'] ?? {}) as Record<string, unknown>;
  return {
    ...tool,
    input_schema: {
      ...tool.input_schema,
      properties: {
        ...properties,
        [QUESTION_ANSWERS_FIELD]: {
          type: 'array',
          description: 'För frågor i FRÅGELISTAN som kundens meddelanden besvarar. Tom lista om ingen besvaras.',
          items: {
            type: 'object',
            properties: {
              question_id: { type: 'string' },
              status: { type: 'string', enum: [...ANSWER_STATUSES], description: 'besvarad, vet_inte, trolig (troligen svarat men inte tydligt) eller uppskattning (kunden anger ett intervall eller en osäker siffra)' },
              evidence: { type: 'string', description: 'Ordagrant utdrag ur kundens meddelande' },
            },
            required: ['question_id', 'status', 'evidence'],
          },
        },
      },
    },
  };
}

/** The list as interpret-request shows it to the model, with the rule for answering it. */
export function questionListPrompt(list: QuestionList): string {
  const open = list.items.filter(q => q.status === 'oppen' || q.status === 'stalld');
  const lines = open.length ? open.map(q => `- ${q.id} | ${q.text}`) : ['- inga'];
  return `FRÅGELISTA (id | fråga), frågor som ännu inte är besvarade:\n${lines.join('\n')}\n`
    + 'Ange i question_answers varje fråga i listan som kunden har besvarat: status "besvarad" med kundens ordagranna svar som evidence, '
    + '"vet_inte" när kunden skriver att den inte vet eller inte kan svara, "trolig" när kunden troligen svarat men inte tydligt, '
    + 'och "uppskattning" när kunden anger en uppskattning, ett intervall eller en osäker siffra (t.ex. "kanske 5 eller 6", "runt tio"). '
    + 'Evidence måste stå ordagrant i ett kundmeddelande. Lägg bara nya, obesvarade prisavgörande frågor i follow_up_questions; upprepa inte frågorna i listan där.';
}

/** Reads the model's question_answers defensively. */
export function parseQuestionAnswers(raw: unknown): QuestionAnswer[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(a => {
    if (!a || typeof a !== 'object') return [];
    const r = a as Record<string, unknown>;
    if (typeof r['question_id'] !== 'string' || typeof r['evidence'] !== 'string' || !ANSWER_STATUSES.includes(r['status'] as AnswerStatus)) return [];
    return [{ question_id: r['question_id'], status: r['status'] as AnswerStatus, evidence: r['evidence'] }];
  }).slice(0, MAX_ITEMS);
}
