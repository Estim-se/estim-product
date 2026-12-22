// Inbox notifications for every channel (flag INBOX_NOTIFY): pure rules for when a conversation with new customer
// messages is ready for a notice, which notice it gets, and the mail itself (one mail per conversation, with a button
// that opens it). Draft and no-draft notices show the request as the company sees it in estim; links in customer text
// are removed. Notices about an unverified sender or a sender to approve carry no customer content at all.
import type { CardMail, CardSection } from './email-card';
import { calc, type Quote } from './quote';
import { handPriceText, listPriceText, priceSum, type PriceChoiceSums } from './price-choice';
import { questionsDone, readQuestionList } from '../../supabase/functions/_shared/question-list';

/** Channels whose customer messages show in Inkorgen and get notices. SMS is hidden; Samtal has its own flow. */
export const NOTIFY_CHANNELS = ['email', 'wa', 'form'] as const;

/** Messages older than this when first seen are never notified (no flood of old notices when the flag turns on). */
export const WINDOW_MS = 60 * 60_000;
/** A finished AI job waits this long first, so the email pipeline's own notice (if any) is recorded before we look. */
export const SETTLE_MS = 60_000;
/** After this long a conversation is notified whatever its AI job is doing. Counted per conversation, in parallel. */
export const GIVE_UP_MS = 4 * 60_000;
/** The worker's heartbeat counts as running for this long; the email pipeline stays silent only meanwhile. */
export const HEARTBEAT_FRESH_MS = 5 * 60_000;

/**
 * 'price_gap' (flag PRICE_GAP_BOX): the AI finished, wrote no draft and asks for a price in the price box.
 * 'price_choice' (flag QUOTE_KEEP_EDITS): the same, asking which of two prices applies in the price choice box.
 * 'case_choice' (flag CASES): the same, asking in the choice box how a new job after a sent, unanswered quote should be handled.
 * 'no_reply_needed' (flag THANKS_NO_REPLY): the customer only thanked or confirmed after a quote had been sent;
 * write-reply wrote nothing, so no notice goes out and the message is only recorded.
 */
export type NoticeKind = 'draft' | 'no_draft' | 'unverified' | 'approve' | 'price_gap' | 'price_choice' | 'case_choice'
  | RuleNoticeKind;
/**
 * IP_NOTIFY_RULES only (the thread's channel part is on):
 * 'autoreply_failed': the automatic reply did not reach the customer (red mail).
 * 'job_ask' (JOB_BANK): the AI asks the company "Gör ni detta?" before it can go on.
 * 'new_request': a genuinely new request in auto mode; one short mail, the reply goes (or went) out by itself.
 * 'case_answer' (CASES): the customer answered whether a new job goes in the same quote; a person confirms.
 */
export type RuleNoticeKind = 'autoreply_failed' | 'job_ask' | 'new_request' | 'case_answer';
/**
 * What the worker records for a conversation: a notice to send, or a reason to send none. IP_NOTIFY_RULES adds
 * 'quiet' (nobody is needed: an automatic follow-up, a person's own draft, mail stored without AI from a known
 * customer) and 'flood' (stored without AI by the flood guard: one digest mail per company and hour instead).
 */
export type ThreadOutcome = NoticeKind | 'covered' | 'answered' | 'no_reply_needed' | 'quiet' | 'flood';

export interface ThreadFacts {
  /** created_at (ms) of the newest customer message without a notice. */
  newestAt: number;
  /** created_at (ms) of the oldest customer message without a notice. */
  oldestAt: number;
  /** The AI job bound to the newest message, if any. */
  job: { state: string; updatedAt: number } | null;
  draftText: string;
  /** 'unverified': the sender could not be verified; 'approve': the sender waits for approval (form, no-reply). */
  review: 'unverified' | 'approve' | null;
  /** The email pipeline already sent "Notis skickad" for this conversation at or after oldestAt. */
  notifiedSince: boolean;
  /** Someone (a person or the auto-reply) already answered after newestAt. */
  answeredSince: boolean;
  /** CASES: the finished job left an empty draft waiting for the choice box (CASE_CHOICE_WAIT). */
  caseChoice?: boolean | undefined;
  /** Item names the price box asks for; set only when PRICE_GAP_BOX covers the conversation's channel. */
  priceGap?: readonly string[] | undefined;
  /** Item names the price choice box asks about; set only when QUOTE_KEEP_EDITS covers the conversation's channel. */
  priceChoice?: readonly string[] | undefined;
  /** THANKS_NO_REPLY: the finished job found that the newest message only thanks or confirms and wrote nothing. */
  thanksOnly?: boolean | undefined;
  /** IP_NOTIFY_RULES covers the conversation's channel: decide by decideThreadRules. Absent: today's rules, unchanged. */
  rules?: RuleFacts | undefined;
}

/** What the IP_NOTIFY_RULES decision needs beyond today's facts. Every value is read only while the flag is on. */
export interface RuleFacts {
  /** Company replies (vv or ai) in the conversation after the newest customer message, oldest first, with delivery. */
  replies: readonly { at: number; from: string; status: string | null }[];
  /** No earlier customer message in this case (thread) itself: a new conversation, or a new case under CASES. */
  firstContact: boolean;
  /** A pending automatic reply bound to the newest message, and the company's mode for the channel. */
  autoQueued: { dueAt: number; mode: 'off' | 'always' | 'deadline' } | null;
  /** The draft is a person's text (drafts.edited), possibly kept or put back by the AI. */
  draftEdited: boolean;
  /** A person changed the draft after the newest customer message and after the AI job finished. */
  draftEditedAfter: boolean;
  /** PERSON_DRAFT_KEEP: the box the AI's held suggestion waits on (from draft_person_holds.ai_warnings). */
  holdBox: 'job_ask' | 'price_gap' | 'price_choice' | null;
  /** JOB_BANK: names the empty, untouched draft asks the company about ("Gör ni detta: …"). */
  jobAsk: readonly string[];
  /** CASES: an open case_choices row ('vantar') for this case: routing opened the new-job choice. */
  caseChoiceOpen: boolean;
  /** CASES: the customer wrote after the company chose to ask them ('fraga'). */
  caseAnswer: boolean;
  /** The flood guard stored the message without AI (the draft carries the flood warning). */
  flood: boolean;
  /** Mail stored without AI because triage called it unrelated (a known customer's other mail). */
  storedOther: boolean;
}

/** IP_NOTIFY_RULES: an AI reply still 'sending' after this long counts as failed. */
export const SENDING_STUCK_MS = 15 * 60_000;
/** IP_NOTIFY_RULES: while the AI job is queued or running the notice waits this long at most (then today's give-up). */
export const JOB_WAIT_MAX_MS = 40 * 60_000;
/**
 * IP_NOTIFY_RULES: a queued automatic reply due within this long of the message is awaited, so the mail can say it went.
 * AUTO_WAIT_MS + AUTO_LATE_MS + SENDING_STUCK_MS stays under WINDOW_MS, so a reply that ends up refused, late or stuck
 * is still decided while its message is in the window.
 */
export const AUTO_WAIT_MS = 30 * 60_000;
/** IP_NOTIFY_RULES: a queued automatic reply this late is treated as stuck: a person is needed. */
export const AUTO_LATE_MS = 10 * 60_000;
/** IP_NOTIFY_RULES: no second mail for a conversation within this long; later messages join the next mail. */
export const COALESCE_MS = 10 * 60_000;

/**
 * IP_NOTIFY_RULES: a mail only when a person is needed (the user's decisions 1, 2 and 5).
 * - A person's reply: nothing. A delivered automatic reply: nothing, except one short "Ny förfrågan" for a new
 *   request. An automatic reply that did not go out: a red mail. One still sending: wait.
 * - A sender to review comes first (that mail carries no customer content); then an open new-job choice (CASES) is
 *   notified as soon as routing opens it.
 * - While the AI job is queued or running: wait (up to JOB_WAIT_MAX_MS), never "Inget utkast". Without a job a sender
 *   to review is notified at once.
 * - A queued automatic reply in mode 'always' due within AUTO_WAIT_MS of the message: wait, so a delivered reply
 *   gives no mail and a refused or failed one ends as a draft that is mailed. Every other queued reply (due later,
 *   'deadline', or an unknown mode) keeps today's draft mail, which says when estim answers by itself: a message is
 *   never recorded as handled while its reply may still fail outside the window.
 * - A draft a person changed after the newest customer message and after the AI: nothing, unless the AI's held
 *   suggestion waits on a box. A person's older draft (kept or put back by the AI) is mailed. Flood mail: the digest.
 *   A batch that is a single thanks-only message: nothing, also when a held draft was put back.
 */
export function decideThreadRules(f: ThreadFacts & { rules: RuleFacts }, now: number): ThreadOutcome | null {
  const r = f.rules;
  if (f.notifiedSince) return 'covered';
  if (r.replies.some(x => x.from === 'vv')) return 'answered';
  const ai = r.replies.filter(x => x.from === 'ai');
  if (ai.length) {
    if (ai.some(x => x.status === 'sent')) return r.firstContact ? 'new_request' : 'answered';
    const last = ai[ai.length - 1]!;
    if (last.status === 'sending' && now - last.at < SENDING_STUCK_MS) return null;
    return 'autoreply_failed';
  }
  if (f.review) return f.review;
  if (r.caseChoiceOpen) return 'case_choice';
  const finished = f.job !== null && (f.job.state === 'done' || f.job.state === 'failed');
  const ready = f.job === null
    ? now - f.newestAt >= GIVE_UP_MS
    : finished ? now - f.job.updatedAt >= SETTLE_MS : now - f.newestAt >= JOB_WAIT_MAX_MS;
  if (!ready) return null;
  const done = f.job?.state === 'done';
  if (r.caseAnswer) return 'case_answer';
  if (done && r.autoQueued?.mode === 'always' && r.autoQueued.dueAt - f.newestAt <= AUTO_WAIT_MS
    && now <= r.autoQueued.dueAt + AUTO_LATE_MS) return null;
  if (done && f.thanksOnly) return 'no_reply_needed';
  if (r.holdBox) return r.holdBox;
  // A person's text survives a failed AI job (the pipeline empties only its own drafts): mail it as their draft.
  if ((done || r.draftEdited) && f.draftText.trim()) return r.draftEditedAfter ? 'quiet' : 'draft';
  if (r.flood) return 'flood';
  if (r.storedOther) return 'quiet';
  if (done && f.caseChoice) return 'case_choice';
  if (done && r.jobAsk.length) return 'job_ask';
  if (done && f.priceGap?.length) return 'price_gap';
  if (done && f.priceChoice?.length) return 'price_choice';
  return 'no_draft';
}

/** The outcome for a conversation, or null while it should wait for its AI job. */
export function decideThread(f: ThreadFacts, now: number): ThreadOutcome | null {
  if (f.rules) return decideThreadRules(f as ThreadFacts & { rules: RuleFacts }, now);
  if (f.notifiedSince) return 'covered';
  if (f.answeredSince) return 'answered';
  const finished = f.job !== null && (f.job.state === 'done' || f.job.state === 'failed');
  const ready = (finished && now - f.job!.updatedAt >= SETTLE_MS) || now - f.newestAt >= GIVE_UP_MS;
  if (!ready) return null;
  if (f.review) return f.review;
  if (f.job?.state === 'done' && f.draftText.trim()) return 'draft';
  // Only a finished job: by then write-reply has saved the empty draft the choice / price boxes show in.
  if (f.job?.state === 'done' && f.caseChoice) return 'case_choice';
  if (f.job?.state === 'done' && f.priceGap?.length) return 'price_gap';
  if (f.job?.state === 'done' && f.priceChoice?.length) return 'price_choice';
  // THANKS_NO_REPLY: the customer only thanked or confirmed after a quote was sent; nothing is written and no mail asks for an answer.
  if (f.job?.state === 'done' && f.thanksOnly) return 'no_reply_needed';
  return 'no_draft';
}

/**
 * One case inside a conversation (CASES): its own facts and whatever extra caller data (thread row, messages)
 * travels with it. `decideConversation` picks the one case that represents the conversation, or returns null while
 * any case in the conversation still waits for its AI job.
 */
export interface ConversationCase<T = unknown> {
  id: string;
  facts: ThreadFacts;
  data: T;
}

// Today's kinds keep their order; the IP_NOTIFY_RULES kinds sit between them (only that flag produces them).
const OUTCOME_PRIORITY: Record<ThreadOutcome, number> = {
  covered: 0,
  answered: 1,
  autoreply_failed: 1.5,
  unverified: 2,
  approve: 3,
  case_choice: 4,
  case_answer: 4.3,
  job_ask: 4.6,
  price_gap: 5,
  price_choice: 6,
  draft: 7,
  no_draft: 8,
  new_request: 8.5,
  flood: 8.7,
  quiet: 8.9,
  no_reply_needed: 9,
};

/**
 * One decision for a conversation of one or more cases (CASES).
 * - If any case reports covered or answered (computed across the whole conversation), returns immediately without
 *   waiting for running jobs.
 * - Otherwise waits (returns null) while any pending case in the conversation is still waiting for its AI job.
 * - Otherwise picks the single highest-priority case (sender review > choice/price boxes > draft > no_draft >
 *   no_reply_needed), breaking ties by newest customer message (then id), so a non-drafting sibling case that wrote
 *   nothing never triggers a second or spurious no-draft mail.
 */
const SILENT_OUTCOMES = new Set<ThreadOutcome>(['answered', 'quiet', 'no_reply_needed']);

export function decideConversation<T>(
  cases: readonly ConversationCase<T>[],
  now: number,
): { winner: ConversationCase<T>; outcome: ThreadOutcome } | null {
  if (!cases.length) return null;
  const outcomes = cases.map(c => ({ c, outcome: decideThread(c.facts, now) }));
  const covered = outcomes.find(x => x.outcome === 'covered');
  if (covered) return { winner: covered.c, outcome: 'covered' };
  // IP_NOTIFY_RULES (decision 5): an open new-job choice is mailed as soon as routing opens it, without waiting for
  // another case's AI job.
  // A sender to review in another case still comes first (its mail carries no customer content).
  const openChoice = outcomes.find(x => x.outcome === 'case_choice' && x.c.facts.rules?.caseChoiceOpen);
  if (openChoice && !outcomes.some(x => x.outcome === 'unverified' || x.outcome === 'approve')) return { winner: openChoice.c, outcome: 'case_choice' };
  // IP_NOTIFY_RULES: a new case's "Ny förfrågan" is not hidden by another case of the conversation being answered.
  const answered = outcomes.find(x => x.outcome === 'answered');
  if (answered && !outcomes.some(x => x.outcome === 'new_request')) return { winner: answered.c, outcome: 'answered' };
  if (outcomes.some(x => x.outcome === null)) return null;
  const ready = outcomes as { c: ConversationCase<T>; outcome: ThreadOutcome }[];
  // IP_NOTIFY_RULES: a new request among cases that need nothing (answered, quiet, thanks) gets its short mail.
  const newRequest = ready.find(x => x.outcome === 'new_request');
  if (newRequest && ready.every(x => x.outcome === 'new_request' || SILENT_OUTCOMES.has(x.outcome))) {
    return { winner: newRequest.c, outcome: 'new_request' };
  }
  ready.sort((a, b) =>
    OUTCOME_PRIORITY[a.outcome] - OUTCOME_PRIORITY[b.outcome]
    || b.c.facts.newestAt - a.c.facts.newestAt
    || a.c.id.localeCompare(b.c.id),
  );
  return { winner: ready[0]!.c, outcome: ready[0]!.outcome };
}

/**
 * The kind stored in inbox_notices, whose check constraint knows none of 'price_gap', 'price_choice', 'case_choice'
 * nor 'no_reply_needed': the first three are stored as 'no_draft' and the last as 'answered' (a message that needs no
 * mail). The row only claims the message (one notice per message); the audit event keeps the real kind.
 */
export function storedKind(o: ThreadOutcome): 'draft' | 'no_draft' | 'unverified' | 'approve' | 'covered' | 'answered' {
  if (o === 'price_gap' || o === 'price_choice' || o === 'case_choice') return 'no_draft';
  // IP_NOTIFY_RULES kinds, on the same check constraint: a mail that needs a person is 'no_draft', the short
  // new-request mail 'draft', and a message that needs no mail 'answered'.
  if (o === 'autoreply_failed' || o === 'job_ask' || o === 'case_answer' || o === 'flood') return 'no_draft';
  if (o === 'new_request') return 'draft';
  return o === 'no_reply_needed' || o === 'quiet' ? 'answered' : o;
}

export function isNoticeKind(o: ThreadOutcome): o is NoticeKind {
  return o !== 'covered' && o !== 'answered' && o !== 'no_reply_needed' && o !== 'quiet' && o !== 'flood';
}

/** Which notice the pending sender asks for: verification failed, or a sender (form, no-reply) to approve. */
export function reviewOf(pendingSender: unknown, unverifiedAudit: boolean): ThreadFacts['review'] {
  if (unverifiedAudit) return 'unverified';
  if (pendingSender == null) return null;
  const source = typeof pendingSender === 'object' ? (pendingSender as { source?: unknown }).source : null;
  return source === 'unverified' ? 'unverified' : 'approve';
}

/**
 * Draft warnings the email pipeline writes when it stores a mail without AI (copied from
 * supabase/functions/_shared/mail-flood.ts and mail-identity.ts, which import Deno modules; a test keeps them equal).
 */
export const FLOOD_WARNING = 'Många mejl på kort tid: AI hoppades över. Svara manuellt.';
export const TRIAGE_OTHER_KEPT_WARNING = 'Mejlet klassades som övrigt men sparades i kundens öppna tråd utan AI. Svara manuellt vid behov.';

/** IP_NOTIFY_RULES: the questions on the saved question list the customer left unanswered (plan C1b, IR 11). */
export function unansweredQuestions(interpretation: unknown): string[] {
  const i = interpretation && typeof interpretation === 'object' ? interpretation as { question_list?: unknown } : null;
  return readQuestionList(i?.question_list).items.filter(q => q.status === 'obesvarad').map(q => q.text).filter(t => t.trim());
}

const AMOUNT = /\d[\d\s.,]*\s*(?:kr\b|kronor\b|sek\b|:-)/i;

/**
 * QUESTION_NOTICE: whether a draft only asks the customer the questions that decide the price, so there is no quote
 * to review yet. The draft carries no amount, and either the saved question list (QUESTION_LIST) still has something
 * to ask or wait for, or, without a list (QUESTIONS_FIRST alone), the interpretation lists follow-up questions and the
 * draft asks something.
 */
export function questionRound(interpretation: unknown, draftText: string): boolean {
  const text = draftText.trim();
  if (!text || AMOUNT.test(text)) return false;
  const i = interpretation && typeof interpretation === 'object' ? interpretation as { question_list?: unknown; follow_up_questions?: unknown } : null;
  if (!i) return false;
  const list = readQuestionList(i.question_list);
  if (list.items.length) return !questionsDone(list);
  return Array.isArray(i.follow_up_questions) && i.follow_up_questions.some(q => typeof q === 'string' && q.trim()) && text.includes('?');
}

// ---------------------------------------------------------------------------------------------------------------
// Mail content

export interface QuoteLine { t: string; q: number; u: string; p: number; opt?: boolean; typ?: string; rot?: boolean }

export interface NoticeContent {
  kind: NoticeKind;
  /** PRICE_NOTICE_SHORT (test mode): the price notices get a short heading; the details stay in the intro. */
  shortHeading?: boolean;
  /** PRICE_NOTICE_FIRST (test mode), price_gap only: "Pris saknas" and "Lägg till pris" come before the customer's message. */
  priceFirst?: boolean;
  channel: string;
  /** No earlier customer message in the conversation: a new request. */
  firstContact: boolean;
  customerName: string | null;
  address: string | null;
  job: string | null;
  /** The newest customer message and when it arrived (ms). */
  message: { text: string; at: number } | null;
  /** The latest quote as stored; owners decides the ROT ceiling (one owner when missing). */
  quote: { lines: QuoteLine[]; addOn: boolean; owners?: number | null } | null;
  draftText: string;
  /** Something the AI was unsure about, shown as "Att kontrollera". */
  check: string | null;
  /** price_gap only: the job items without a price; quantity 0 or less is left out of the mail. */
  missing?: { name: string; quantity?: number | undefined; unit?: string | undefined }[];
  /** price_choice only: per item the person's own price and the price list's, excl. VAT. */
  choices?: PriceChoiceSums[];
  /** case_choice only: the sent, unanswered quote's number, if available. */
  parentQuoteNr?: string | null;
  /**
   * QUESTION_NOTICE, draft only: the draft only asks the price-deciding questions. 'manual': it waits for a person;
   * 'auto': it is queued to go out automatically.
   */
  questions?: 'manual' | 'auto';
  /**
   * IP_NOTIFY_RULES covers the conversation: links in customer text cannot be clicked (wider list of domains), the
   * reply text is always shown and quote lines only when the draft attaches the quote, and the note under the button
   * says when estim answers by itself instead of "Inget skickas…".
   */
  rules?: boolean;
  /** IP_NOTIFY_RULES: estim already answered by itself ({ sent }) or will at this time (ms). */
  auto?: { sent: true } | { at: number } | undefined;
  /** IP_NOTIFY_RULES, draft: the draft attaches the quote ("Offert #…"), so its lines and total are shown. */
  attachesQuote?: boolean;
  /** job_ask (JOB_BANK): the work the AI asks the company about. */
  jobAsk?: string[];
  /** IP_NOTIFY_RULES, draft: the draft is a person's own text that is still there (kept or put back by the AI). */
  ownDraft?: boolean;
  /** autoreply_failed: the reply that did not reach the customer. */
  failedReply?: string | null;
  /** IP_NOTIFY_RULES: questions on the question list the customer did not answer (status 'obesvarad'). */
  unanswered?: string[];
}

const VIA: Record<string, string> = { email: 'e-post', wa: 'WhatsApp', form: 'webbformulär' };
const MAX_QUOTE_CHARS = 400;

/** Plain one-line text: control characters and line breaks become spaces. */
function oneLine(value: string | null | undefined, max = 120): string {
  const spaced = Array.from(value ?? '', ch => (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f ? ' ' : ch)).join('');
  const text = spaced.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const WEB_LINK = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
const BARE_DOMAIN = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:se|com|nu|net|org|io|eu|info|biz|co|me|app|dev|xyz|online|site|link|shop)\b(?:\/[^\s<>"]*)?/gi;

/** IP_NOTIFY_RULES: top-level domains that make even a one-letter name a link (t.me, x.com, g.co, x.one). */
const KNOWN_TLDS = 'se|com|nu|net|org|io|eu|info|biz|co|me|app|dev|xyz|online|site|link|shop|dk|no|fi|is|de|uk|fr|nl|be|at|ch|pl|es|it|pt|ee|lv|lt|ru|cn|us|ca|au|in|jp|br|gov|edu|top|club|live|store|tech|ai|page|sh|icu|buzz|work|click|zip|mov|ly|gl|to|cc|tk|ml|ga|cf|gq|pw|ws|gg|im|vc|tv|pro|one|fyi|sbs|cfd|bond|cyou|lat|cloud|digital|email|world|today|life|space|website|fun|vip|win|bid|loan|review|stream|download|support|help|news|blog|mobi|asia|rest|bar|monster|quest';
/**
 * IP_NOTIFY_RULES: links found by shape, not only by a list. A name.tld with a 2-24 letter domain is a link when a path
 * follows (t.me/evilbot, a.se/b), when the domain is a known one (x.com, g.co, x.one), or when the name has two
 * characters or more (evil.gg). A bare one-letter abbreviation without a path, such as "t.ex", "bl.a" or "o.s.v", is
 * left alone, as are email addresses.
 */
const BARE_DOMAIN_ANY = new RegExp(
  '\\b(?:[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.[a-z]{2,24}(?=\\/)'
  + `|[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${KNOWN_TLDS})\\b`
  + '|[a-z0-9-]{2,}(?:\\.[a-z0-9-]+)*\\.[a-z]{2,24}\\b)(?!@)(?:\\/[^\\s<>"]*)?',
  'gi',
);
// IP_NOTIFY_RULES: a bare IPv4 host, with an optional port and path, is a link too.
const IP_HOST = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?(?:\/[^\s<>"]*)?/g;

/**
 * Short customer fields (name, address, job) with every link removed: http(s) and www addresses and bare domains with
 * a path or a common top-level domain. The message itself keeps its links, under a warning. `wide` (IP_NOTIFY_RULES)
 * catches any name.tld shape (BARE_DOMAIN_ANY) and bare IP hosts.
 */
export function withoutLinks(text: string, wide = false): string {
  return text
    .replace(WEB_LINK, '[länk]')
    .replace(wide ? BARE_DOMAIN_ANY : BARE_DOMAIN, (m, offset: number, all: string) => (all[offset - 1] === '@' ? m : '[länk]'))
    .replace(wide ? IP_HOST : /(?!)/g, '[länk]');
}

/** Whether customer text contains something a mail program shows as a link (an email address does not count). */
export function hasLink(text: string, wide = false): boolean {
  return withoutLinks(text, wide) !== text;
}

export const LINK_WARNING = 'Meddelandet innehåller en länk. Öppna den bara om du känner igen och litar på avsändaren.';
/** IP_NOTIFY_RULES: the links are shown but cannot be clicked. */
export const INERT_LINK_WARNING = 'Meddelandet innehåller en länk. Den går inte att klicka på här. Öppna den bara om du känner igen och litar på avsändaren.';

/**
 * IP_NOTIFY_RULES: customer text where every link stays readable but no mail program can make it clickable:
 * "https://evil.example/x" becomes "https[:]//evil[.]example/x" (an email address stays as it is).
 */
export function inertLinks(text: string): string {
  const defang = (m: string) => m.replace(/^(https?):\/\//i, '$1[:]//').replace(/\./g, '[.]');
  return text
    .replace(WEB_LINK, defang)
    .replace(BARE_DOMAIN_ANY, (m, offset: number, all: string) => (all[offset - 1] === '@' || all[offset - 1] === '[' ? m : defang(m)))
    .replace(IP_HOST, defang);
}

/** Like oneLine, but a cut never leaves half a link behind (a cut link would point somewhere else). */
function messageText(text: string, max: number, wide = false): string {
  const full = oneLine(text, Number.MAX_SAFE_INTEGER);
  if (full.length <= max) return full;
  const cut = full.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  // The word the cut falls in, whole: if it is a link, end before it instead.
  const word = full.slice(lastSpace + 1).split(' ')[0] ?? '';
  return `${(lastSpace > 0 && hasLink(word, wide) ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

const cleanNarrow = (value: string | null | undefined, max = 120) => oneLine(withoutLinks(value ?? ''), max);
const clean = cleanNarrow;
// IP_NOTIFY_RULES: short fields keep their words but no link can be clicked (a job such as "el.central" stays readable).
const cleanWide = (value: string | null | undefined, max = 120) => oneLine(inertLinks(value ?? ''), max);
/** "14:30" in Swedish time. */
const clock = (at: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' }).format(at);
const stockholmDay = (t: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
/** IP_NOTIFY_RULES: "kl 14:30" today, "i morgon kl 07:00", otherwise "den 23 dec kl 07:00" (Swedish time). */
export function atText(at: number, now: number): string {
  if (stockholmDay(at) === stockholmDay(now)) return `kl ${clock(at)}`;
  if (stockholmDay(at) === stockholmDay(now + 86_400_000)) return `i morgon kl ${clock(at)}`;
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', day: 'numeric', month: 'short' }).format(at).replace('.', '');
  return `den ${date} kl ${clock(at)}`;
}
const cleanFirm = (name: string | null | undefined) => oneLine(name, 120).replace(/\*/g, '') || 'ditt företag';

export function kr(n: number): string {
  return `${Math.round(n).toLocaleString('sv-SE').replace(/\s/g, ' ')} kr`;
}

/** "idag 09:12", "igår 16:40" or "3 dec 09:12", in Swedish time. */
export function whenText(at: number, now: number): string {
  const day = (t: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' }).format(at);
  if (day(at) === day(now)) return `idag ${time}`;
  if (day(at) === day(now - 86_400_000)) return `igår ${time}`;
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', day: 'numeric', month: 'short' }).format(at).replace('.', '');
  return `${date} ${time}`;
}

interface QuoteSummary {
  lines: [string, string][];
  total: [string, string];
  /** What the customer pays incl. VAT, after ROT when ROT applies. */
  pay: [string, string];
  preheader: string;
}

/**
 * The quote's rows and totals. The amounts come from calc in quote.ts, the same helper the quote panel in Inkorgen
 * uses, so the mail and the panel show the same numbers.
 */
function quoteLines(quote: NoticeContent['quote']): QuoteSummary | null {
  if (!quote) return null;
  const used = quote.lines.filter(l => l && typeof l.p === 'number' && typeof l.q === 'number' && (!l.opt || quote.addOn));
  if (!used.length) return null;
  const qty = (n: number) => n.toLocaleString('sv-SE').replace(/\s/g, ' ');
  const rows: [string, string][] = used.map(l => [
    l.q === 1 ? clean(l.t, 80) : `${clean(l.t, 70)}, ${qty(l.q)} ${clean(l.u, 10)}`.trim(),
    kr(l.q * l.p),
  ]);
  const calcLines: Quote['lines'] = used.map(l => ({ t: l.t, typ: l.typ ?? '', q: l.q, u: l.u, p: l.p, rot: l.rot === true, ...(l.opt ? { opt: true } : {}) }));
  const sums = calc({ nr: '', owners: quote.owners ?? 1, addOn: quote.addOn, prisform: '', lines: calcLines });
  const payLabel = `Kunden betalar inkl. moms${sums.av > 0 ? ' efter ROT' : ''}`;
  return {
    lines: rows,
    total: ['Summa exkl. moms', kr(sums.exkl)],
    pay: [payLabel, kr(sums.betala)],
    preheader: `Utkast klart: ${kr(sums.exkl)} exkl. moms. Kunden betalar ${kr(sums.betala)} inkl. moms${sums.av > 0 ? ' efter ROT' : ''}.`,
  };
}

export interface NoticeMail { subject: string; card: Omit<CardMail, 'appUrl'> }

/** The mail for one conversation and one recipient role. */
export function noticeMail(c: NoticeContent, input: { companyName: string | null | undefined; role: string; threadUrl: string; now: number }): NoticeMail {
  const firm = cleanFirm(input.companyName);
  const via = VIA[c.channel] ? ` via ${VIA[c.channel]}` : '';
  const footer = [`Du får det här mejlet eftersom du är ${input.role === 'ägare' ? 'ägare' : 'användare'} i ${firm} i estim.`, 'estim · estim.se'];
  const button = (label: string) => ({ label, url: input.threadUrl });

  if (c.kind === 'unverified') {
    return {
      subject: 'Nytt meddelande att granska i estim',
      card: {
        preheader: 'Avsändaren kunde inte verifieras. Kontrollera innan du svarar.',
        pill: { text: 'Att granska', tone: 'red' },
        heading: 'Nytt meddelande att granska',
        intro: [
          `Ett nytt meddelande har kommit in${via} till **${firm}**, men avsändaren kunde inte verifieras. Det kan vara förfalskat.`,
          'Öppna det i estim och kontrollera avsändaren innan du svarar. Var försiktig med länkar och bilagor.',
        ],
        sections: [],
        button: button('Öppna och kontrollera'),
        buttonNote: 'Inget skickas till kunden utan ditt godkännande.',
        footer,
      },
    };
  }
  if (c.kind === 'approve') {
    return {
      subject: 'Ny avsändare att godkänna i estim',
      card: {
        preheader: 'Godkänn avsändaren i estim innan du svarar.',
        pill: { text: 'Godkänn avsändare', tone: 'amber' },
        heading: 'Ny avsändare att godkänna',
        intro: [
          `Ett nytt meddelande har kommit in${via} till **${firm}** från en avsändare som behöver godkännas, till exempel ett webbformulär eller en adress som inte tar emot svar.`,
          'Godkänn avsändaren i estim innan du svarar.',
        ],
        sections: [],
        button: button('Öppna och godkänn'),
        buttonNote: 'Inget skickas till kunden utan ditt godkännande.',
        footer,
      },
    };
  }

  // IP_NOTIFY_RULES: customer fields lose links from the wider list of domains; today's list otherwise.
  const rules = c.rules === true;
  const clean = rules ? cleanWide : cleanNarrow;
  const name = clean(c.customerName, 80) || 'en kund';
  const job = clean(c.job, 80), address = clean(c.address, 80);
  // IP_NOTIFY_RULES (plan C3): quote lines only when the draft attaches the quote.
  const lines = rules && !c.attachesQuote ? null : quoteLines(c.quote);
  // IP_NOTIFY_RULES: when estim answers by itself after a deadline, the note says so instead of "Inget skickas…".
  const queuedAt = rules && c.auto && 'at' in c.auto ? c.auto.at : null;
  const approvalNote = queuedAt !== null ? `estim svarar automatiskt ${atText(queuedAt, input.now)} om ingen har svarat.` : 'Inget skickas till kunden utan ditt godkännande.';
  // IP_NOTIFY_RULES: every text in a section loses clickable links, not only the customer's message.
  const inert = (text: string) => (rules ? inertLinks(text) : text);
  const sections: CardSection[] = [];
  if (c.message?.text.trim()) {
    const raw = messageText(c.message.text, c.kind === 'new_request' ? 200 : MAX_QUOTE_CHARS, rules);
    if (hasLink(raw, rules)) sections.push({ kind: 'warning', text: rules ? INERT_LINK_WARNING : LINK_WARNING });
    sections.push({
      kind: 'quote',
      label: c.kind === 'case_answer' ? 'Kunden svarade' : c.firstContact ? 'Förfrågan' : 'Meddelande',
      text: rules ? inertLinks(raw) : raw,
      links: !rules,
      meta: [clean(c.customerName, 80) || null, VIA[c.channel] ? `via ${VIA[c.channel]}` : null, whenText(c.message.at, input.now)].filter(Boolean).join(' · '),
    });
    if (c.kind === 'draft' && lines && !c.questions) sections.push({
      kind: 'button',
      ...button('Granska och skicka offerten'),
      note: approvalNote,
    });
  }
  const rows: [string, string][] = [];
  if (clean(c.customerName, 80)) rows.push(['Kund', name]);
  if (address) rows.push(['Adress', address]);
  if (job) rows.push(['Uppdrag', job]);
  if (rows.length) sections.push({ kind: 'rows', rows });
  // IP_NOTIFY_RULES (plan C1b): the questions the customer left unanswered, listed in the price and choice mails.
  const unanswered: CardSection[] = rules && c.unanswered?.length
    ? [{ kind: 'lines', label: 'Obesvarade frågor', lines: c.unanswered.slice(0, 10).map((q): [string, string] => [clean(q, 160), '']) }]
    : [];

  const first = clean(c.customerName, 80).split(' ')[0] ?? '';
  const whose = first ? `${/[sxz]$/i.test(first) ? first : `${first}s`} förfrågan` : 'en förfrågan';

  if (c.kind === 'autoreply_failed') {
    const failed = c.failedReply?.trim() ? [{ kind: 'quote' as const, label: 'Svaret som inte skickades', text: inert(oneLine(c.failedReply, MAX_QUOTE_CHARS)) }] : [];
    return {
      subject: `Autosvaret till ${first || 'en kund'} kunde inte skickas`,
      card: {
        preheader: 'Kunden har inte fått något svar. Skicka svaret själv i estim.',
        pill: { text: 'Autosvaret skickades inte', tone: 'red' },
        heading: 'Autosvaret kunde inte skickas',
        intro: [`estim försökte svara ${first || 'kunden'} automatiskt, men svaret gick inte fram. Kunden har inte fått något svar. Öppna konversationen och skicka svaret själv.`],
        sections: [...sections, ...failed],
        button: button('Öppna och skicka själv'),
        footer,
      },
    };
  }

  if (c.kind === 'job_ask') {
    const names = (c.jobAsk ?? []).map(n => clean(n, 80)).filter(Boolean);
    const list = names.join(', ') || 'ett arbete';
    return {
      subject: `Gör ni detta: ${oneLine(list, 80)}? Svara i estim så att AI:n kan fortsätta`,
      card: {
        preheader: 'estim behöver veta om ni utför arbetet innan svaret kan skrivas.',
        pill: { text: 'Gör ni detta?', tone: 'amber' },
        heading: 'Gör ni detta?',
        intro: [`estim har läst ${whose} och behöver veta om ni utför ${names.length > 1 ? 'följande arbeten' : 'följande arbete'}. Svara i estim så att AI:n kan fortsätta.`],
        sections: [...sections, { kind: 'lines', label: 'Gör ni detta?', lines: names.map((n): [string, string] => [n, '']) }],
        button: button('Svara i estim'),
        buttonNote: 'Inget svar skickas till kunden förrän du har svarat.',
        footer,
      },
    };
  }

  if (c.kind === 'case_answer') {
    return {
      subject: `${first || 'Kunden'} svarade om det nya jobbet: bekräfta i estim`,
      card: {
        preheader: 'Kunden har svarat om det nya jobbet ska ingå i samma offert. Bekräfta i estim.',
        pill: { text: 'Kunden svarade', tone: 'amber' },
        heading: 'Kunden svarade: bekräfta i estim',
        intro: ['Ni frågade kunden om det nya jobbet ska ingå i samma offert eller bli en egen. Kunden har svarat. Läs svaret och bekräfta valet i estim.'],
        sections,
        button: button('Öppna och bekräfta'),
        buttonNote: 'Inget svar skickas till kunden förrän du har bekräftat och godkänt svaret.',
        footer,
      },
    };
  }

  if (c.kind === 'new_request') {
    const sent = !!c.auto && 'sent' in c.auto;
    const at = c.auto && 'at' in c.auto ? c.auto.at : null;
    const status = sent ? 'estim har svarat' : 'estim svarar automatiskt';
    return {
      subject: `Ny förfrågan från ${name}${job ? `: ${job}` : ''}`,
      card: {
        preheader: sent ? 'estim har svarat kunden automatiskt.' : 'estim svarar kunden automatiskt.',
        pill: { text: status, tone: 'green' },
        heading: `Ny förfrågan från ${name}`,
        intro: [sent
          ? 'estim har svarat kunden automatiskt. Du behöver inte göra något nu; du får ett mejl när en person behövs.'
          : `estim svarar kunden automatiskt${at !== null ? ` ${atText(at, input.now)}` : ''}. Du behöver inte göra något nu; du får ett mejl när en person behövs.`],
        sections,
        button: button('Öppna konversationen'),
        footer,
      },
    };
  }

  if (c.kind === 'case_choice') {
    const parentNr = clean(c.parentQuoteNr, 40);
    const existingQuote = parentNr ? `offert #${parentNr}` : 'en tidigare offert';
    return {
      subject: `Välj hur ett nytt jobb ska hanteras för ${first || 'en kund'}`,
      card: {
        preheader: 'Kunden nämner ett nytt jobb medan en offert är obesvarad. Välj i estim hur det ska hanteras.',
        pill: { text: 'Nytt jobb', tone: 'amber' },
        heading: 'Välj hur det nya jobbet ska hanteras',
        intro: [
          `Kunden nämner ett nytt jobb medan ${existingQuote} fortfarande är obesvarad. Välj i estim: Lägg i samma offert, Eget ärende eller Fråga kunden.`,
        ],
        // IP_NOTIFY_RULES (plan C1b): a missing price is named in the same mail, as are unanswered questions.
        sections: rules && c.missing?.length
          ? [...sections, { kind: 'lines', label: 'Pris saknas', lines: c.missing.map((m): [string, string] => [clean(m.name, 80), '']) }, ...unanswered]
          : [...sections, ...unanswered],
        button: button('Öppna och välj'),
        buttonNote: 'Inget svar skickas till kunden förrän du har valt och godkänt svaret.',
        footer,
      },
    };
  }

  if (c.kind === 'price_choice') {
    const choices = c.choices ?? [];
    const one = choices.length <= 1;
    return {
      subject: `estim behöver veta vilket pris som gäller för att kunna svara ${first || 'en kund'}`,
      card: {
        preheader: one ? 'Ett arbete har två priser.' : 'Några arbeten har två priser.',
        pill: { text: 'Välj pris', tone: 'amber' },
        heading: c.shortHeading ? 'Välj ett pris' : 'Välj pris så att estim kan skriva klart svaret',
        intro: [one
          ? `estim har läst ${whose}, men följande arbete har både ett pris som du har satt i offerten och ett pris i din prislista. Välj i estim vilket som ska gälla.`
          : `estim har läst ${whose}, men följande arbeten har både ett pris som du har satt i offerten och ett pris i din prislista. Välj i estim vilka som ska gälla.`],
        // Same layout as the missing-price notice: request, customer rows, then per item the two prices that clash.
        sections: [...sections, ...choices.map((ch): CardSection => ({ kind: 'lines', label: clean(ch.name, 80), lines: [
          [`Ditt pris (${handPriceText(ch)})`, priceSum(ch.hand.sum)],
          [`Prislistan (${listPriceText(ch)})`, priceSum(ch.list.sum)],
        ] })), ...unanswered],
        button: { label: 'Välj pris', url: input.threadUrl },
        buttonNote: 'Priser exkl. moms. Inget svar skickas till kunden förrän du har valt pris och godkänt svaret.',
        footer,
      },
    };
  }

  if (c.kind === 'price_gap') {
    const qty = (n: number) => n.toLocaleString('sv-SE').replace(/\s/g, ' ');
    const missing: [string, string][] = (c.missing ?? []).map(m => [
      clean(m.name, 80),
      typeof m.quantity === 'number' && m.quantity > 0 ? `${qty(m.quantity)} ${clean(m.unit, 10)}`.trim() : '',
    ]);
    const one = missing.length === 1;
    return {
      subject: `estim efterfrågar ett pris för att kunna svara ${first || 'en kund'}`,
      card: {
        preheader: one ? 'Ett arbete saknar pris i din prislista.' : 'Några arbeten saknar pris i din prislista.',
        pill: { text: 'Pris saknas', tone: 'amber' },
        heading: c.shortHeading ? 'Lägg till ett pris' : 'Lägg till pris så att estim kan skriva klart svaret',
        intro: [one
          ? `estim har läst ${whose}, men följande arbete saknar pris i din prislista. Lägg till priset i estim så att svaret kan skrivas klart.`
          : `estim har läst ${whose}, men följande arbeten saknar pris i din prislista. Lägg till priserna i estim så att svaret kan skrivas klart.`],
        // Same layout as the quote draft notice: request, customer rows, then the items in place of the price lines.
        sections: c.priceFirst
          ? [{ kind: 'lines', label: 'Pris saknas', lines: missing }, { kind: 'button', label: 'Lägg till pris', url: `${input.threadUrl}&pris=1` }, ...sections, ...unanswered]
          : [...sections, { kind: 'lines', label: 'Pris saknas', lines: missing }, ...unanswered],
        button: { label: 'Lägg till pris', url: `${input.threadUrl}&pris=1` },
        buttonNote: 'Inget svar skickas till kunden förrän du har lagt till priset och godkänt svaret.',
        footer,
      },
    };
  }

  const subjectBase = c.firstContact
    ? `Ny offertförfrågan${job ? `: ${job}` : ''}${job && address ? `, ${address}` : ''}`
    : `Nytt meddelande från ${name}`;

  if (c.kind === 'no_draft') {
    return {
      subject: `${subjectBase} – inget utkast`,
      card: {
        preheader: 'estim kunde inte ta fram ett svarsutkast. Läs meddelandet i estim.',
        pill: { text: 'Inget utkast', tone: 'amber' },
        heading: c.firstContact ? `Ny offertförfrågan från ${name}` : `Nytt meddelande från ${name}`,
        intro: ['estim kunde inte ta fram ett svarsutkast automatiskt. Läs meddelandet och svara i estim, där kan du också försöka igen.'],
        sections,
        button: button('Öppna konversationen'),
        footer,
      },
    };
  }

  // QUESTION_NOTICE: the draft only asks questions, so the mail shows them and no quote lines, total or quote button.
  if (c.questions) {
    const auto = c.questions === 'auto';
    sections.push({ kind: 'quote', label: 'Frågor till kunden', text: inert(oneLine(c.draftText, MAX_QUOTE_CHARS)) });
    return {
      subject: c.firstContact ? `Ny förfrågan${job ? `: ${job}` : ''}${job && address ? `, ${address}` : ''}` : subjectBase,
      card: {
        preheader: auto ? 'estim ställer frågor till kunden innan priset räknas fram.' : 'estim har skrivit frågor till kunden. Granska och skicka dem.',
        pill: { text: 'Frågor till kunden', tone: 'amber' },
        heading: c.firstContact ? `Ny förfrågan från ${name}` : `Nytt meddelande från ${name}`,
        intro: [auto
          ? 'estim behöver veta lite mer innan priset kan räknas fram och ställer frågorna till kunden. Du får ett nytt mejl när offertutkastet är klart att granska.'
          : 'estim behöver veta lite mer innan priset kan räknas fram och har skrivit frågor till kunden. Granska frågorna och skicka dem när de ser rätt ut.'],
        sections,
        button: button(auto ? 'Öppna konversationen' : 'Granska frågorna'),
        buttonNote: auto ? 'Svaret med frågorna skickas automatiskt.' : approvalNote,
        footer,
      },
    };
  }
  if (rules) {
    // IP_NOTIFY_RULES (plan C3): the reply text always, the quote's lines only when the draft attaches it.
    if (c.draftText.trim()) sections.push({ kind: 'quote', label: c.ownDraft ? 'Ditt utkast' : 'Svar till kunden', text: inert(oneLine(c.draftText, MAX_QUOTE_CHARS)) });
    if (lines) sections.push({ kind: 'lines', label: 'Bifogad offert', lines: lines.lines, total: lines.total, pay: lines.pay });
  } else if (lines) sections.push({ kind: 'lines', label: 'Utkast', lines: lines.lines, total: lines.total, pay: lines.pay });
  else if (c.draftText.trim()) sections.push({ kind: 'quote', label: 'Utkast', text: oneLine(c.draftText, MAX_QUOTE_CHARS) });
  sections.push(...unanswered);
  const check = clean(c.check, 200);
  if (check) sections.push({ kind: 'note', title: 'Att kontrollera', text: check });
  return {
    subject: subjectBase,
    card: {
      preheader: lines ? lines.preheader : 'Ett svarsutkast är klart att granska.',
      // The notice goes out after the AI: reply text and quote are both done by then.
      pill: rules && c.ownDraft ? { text: 'Ditt utkast finns kvar', tone: 'amber' } : { text: lines ? 'Offertutkast klart' : 'Svarsutkast klart', tone: 'green' },
      heading: c.firstContact ? `Ny offertförfrågan från ${name}` : `Nytt meddelande från ${name}`,
      // IP_NOTIFY_RULES: a person's own draft is still there; the customer wrote again since it was written.
      intro: [rules && c.ownDraft
        ? 'Kunden har skrivit igen. Ditt utkast finns kvar och har inte skickats. Läs meddelandet och skicka när svaret ser rätt ut.'
        : lines
        ? 'estim har läst förfrågan och tagit fram ett första utkast utifrån era priser. Granska, justera och skicka när det ser rätt ut.'
        : 'estim har läst meddelandet och skrivit ett svarsutkast. Granska, justera och skicka när det ser rätt ut.'],
      sections,
      button: button(lines ? 'Granska och skicka offerten' : 'Granska och skicka svaret'),
      buttonNote: approvalNote,
      footer,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// IP_NOTIFY_RULES: the flood digest (plan C2.1). Mail the flood guard stored without AI gets one mail per company and
// hour: why, and one row per mail (sender, subject without links, time, known or new sender). Never the mail body.

export interface FloodRow { senderName: string | null; senderAddress: string | null; subject: string | null; at: number; known: boolean }

export interface FloodDigest {
  rows: FloodRow[];
  /** One sender above its hourly limit, or the company above its own. */
  cause: { kind: 'sender'; address: string; count: number } | { kind: 'company'; count: number; from: number; to: number; cap: number };
  /** When the AI reads new mail again (ms), if known. */
  resumeAt: number | null;
}

const MAX_FLOOD_ROWS = 20;

export function floodMail(d: FloodDigest, input: { companyName: string | null | undefined; role: string; inboxUrl: string; now: number }): NoticeMail {
  const firm = cleanFirm(input.companyName);
  const n = d.rows.length;
  const cause = d.cause.kind === 'sender'
    ? `${cleanWide(d.cause.address, 80)} skickade ${d.cause.count} mejl på en timme.`
    : `${d.cause.count} mejl mellan ${clock(d.cause.from)} och ${clock(d.cause.to)}, gränsen är ${d.cause.cap} i timmen.`;
  const shown = d.rows.slice(0, MAX_FLOOD_ROWS).map((r): [string, string] => {
    const who = [cleanWide(r.senderName, 60), r.senderAddress ? `<${cleanWide(r.senderAddress, 80)}>` : ''].filter(Boolean).join(' ') || 'Okänd avsändare';
    const subject = cleanWide(r.subject, 80) || '(inget ämne)';
    return [`${subject} – ${who}, ${r.known ? 'befintlig kund' : 'ny avsändare'}`, whenText(r.at, input.now)];
  });
  const more = n > MAX_FLOOD_ROWS ? [`och ${n - MAX_FLOOD_ROWS} till`] : [];
  return {
    subject: `${n} mejl väntar på dig: AI:n har inte läst ${n === 1 ? 'det' : 'dem'}`,
    card: {
      preheader: 'Många mejl på kort tid: AI:n hoppade över dem. Svara manuellt eller låt AI:n hantera dem i estim.',
      pill: { text: 'AI:n har inte läst', tone: 'amber' },
      heading: `${n} mejl väntar på dig`,
      intro: [
        `Många mejl kom in till **${firm}** på kort tid, så AI:n läste inte ${n === 1 ? 'det här' : 'de här'}: ${cause}`,
        ...(d.resumeAt !== null ? [`AI:n tar nya mejl igen från kl ${clock(d.resumeAt)}.`] : []),
        'Öppna dem i inkorgen. Där kan du svara själv eller välja "Låt AI hantera" per konversation.',
        ...more,
      ],
      sections: [{ kind: 'lines', label: 'Mejlen', lines: shown }],
      button: { label: 'Öppna i inkorgen', url: input.inboxUrl },
      footer: [`Du får det här mejlet eftersom du är ${input.role === 'ägare' ? 'ägare' : 'användare'} i ${firm} i estim.`, 'estim · estim.se'],
    },
  };
}

/** IP_NOTIFY_RULES (plan C1.6): after the worker was down, one mail per company about the messages it missed. */
export function catchUpMail(count: number, input: { companyName: string | null | undefined; role: string; inboxUrl: string }): NoticeMail {
  const firm = cleanFirm(input.companyName);
  return {
    subject: `${count} ${count === 1 ? 'meddelande' : 'meddelanden'} utan notis i estim`,
    card: {
      preheader: 'Notiserna låg nere en stund. Se över inkorgen.',
      pill: { text: 'Utan notis', tone: 'amber' },
      heading: `${count} ${count === 1 ? 'meddelande' : 'meddelanden'} utan notis`,
      intro: [`Notiserna från estim låg nere en stund, så du fick inget mejl om ${count === 1 ? 'ett nytt meddelande' : `${count} nya meddelanden`} till **${firm}**. Se över inkorgen så att inget blir liggande.`],
      sections: [],
      button: { label: 'Öppna inkorgen', url: input.inboxUrl },
      footer: [`Du får det här mejlet eftersom du är ${input.role === 'ägare' ? 'ägare' : 'användare'} i ${firm} i estim.`, 'estim · estim.se'],
    },
  };
}
