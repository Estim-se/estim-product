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

export type CaseKind = 'huvud' | 'tillagg' | 'uppfoljning';
export type CaseRelation = 'foljdfraga' | 'andring' | 'ny_forfragan';
export const CASE_RELATIONS: readonly CaseRelation[] = ['foljdfraga', 'andring', 'ny_forfragan'];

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
  opts: { rejected?: number; conversations?: boolean } = {},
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
    return { route, links, conversationAnchor, joins, choiceParent, unplaced };
  };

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
