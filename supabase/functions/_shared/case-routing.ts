// Cases, step 9: which case (thread) an incoming customer message belongs to (flag CASES; decisions in
// docs/channels/thread-cases-display.md, SQL in docs/channels/thread-cases.sql). Pure rules: no I/O, no model call and
// no channel code, so every channel adapter (email now, WhatsApp later) feeds the same table and the app's tests run it.
//
// The adapter gives verified signals; the customer's cases come from the database; the classifier (case-classify.ts)
// only refines what a verified signal already allows, or offers a suggestion a person decides on:
//
//   anchor (a verified signal points at a case of this customer):
//     completed                          -> new case, 'uppfoljning' linked to it (a completed case never receives)
//     closed ('stangd')                  -> new case
//     won,  follow-up question           -> stays, keep_status (stays 'vunnen', shows unanswered); a person answers
//     won,  change                       -> new add-on thread, 'tillagg' linked to the won case
//     won,  new job                      -> new case
//     won,  no usable classifier answer  -> stays, keep_status, flagged for checking
//     open, follow-up question or change -> stays (a change gets a new quote version from the normal interpretation)
//     open, new job                      -> new case, merge into the anchor offered
//     open, no usable classifier answer  -> stays (as the mail thread did before), never sent automatically
//   no anchor:
//     no open case                       -> new case
//     the classifier points at an open case -> new case, that case offered as merge ("Gäller eventuellt #1002")
//     the classifier says new            -> new case
//     no usable classifier answer        -> new case, the latest open case offered as merge
//
// Never a guess into a won case: only a verified signal reaches one, and only won cases are never offered as merge.
// Every route the classifier decided, every uncertain one and every route into a won case is manualOnly: its draft is
// never sent automatically. Only a rule with no existing case to point at (a customer without cases) may go out.

export type CaseKind = 'huvud' | 'tillagg' | 'uppfoljning';
export type CaseRelation = 'foljdfraga' | 'andring' | 'ny_forfragan';
export const CASE_RELATIONS: readonly CaseRelation[] = ['foljdfraga', 'andring', 'ny_forfragan'];

/** Verified signals from a channel adapter. caseId: a case the message replies to (email: In-Reply-To/References
 * pointing at a message of that thread); repliedToCompany: that message was one the company sent; quoteNumbers:
 * quote numbers written in the text (only those that belong to one of this customer's cases count). */
export interface CaseSignals {
  caseId?: string | null;
  repliedToCompany?: boolean;
  quoteNumbers?: readonly string[];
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
}

/** A classifier answer that case-classify.ts accepted (case id from the list it was shown, or 'new'). */
export interface ClassifierAnswer {
  caseId: string;
  relation: CaseRelation;
}

export type CaseBasis = 'reply_to_company' | 'mail_thread' | 'quote_number' | 'none';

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

/** Confidence recorded when the classifier decided; a rule is 1, a fallback without a usable answer 0.5. */
export const AI_CONFIDENCE = 0.8;
export const FALLBACK_CONFIDENCE = 0.5;
/** At most this many open cases are shown to the classifier (latest activity first). */
export const MAX_CLASSIFIER_CASES = 10;

const won = (c: CustomerCase): boolean => c.status === 'vunnen' && !c.completed;
const open = (c: CustomerCase): boolean => !c.completed && c.status !== 'vunnen' && c.status !== 'stangd';
const byActivity = (a: CustomerCase, b: CustomerCase): number => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '');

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
  if (replied) return { anchor: replied, basis: signals.repliedToCompany ? 'reply_to_company' : 'mail_thread' };
  const numbers = new Set(signals.quoteNumbers ?? []);
  if (!numbers.size) return null;
  const hits = cases.filter(c => c.quoteNrs.some(nr => numbers.has(nr)));
  return hits.length === 1 ? { anchor: hits[0]!, basis: 'quote_number' } : null;
}

/** The cases the classifier is asked about, or [] when no answer can change the route (then no model call). */
export function classifierCases(signals: CaseSignals, cases: readonly CustomerCase[]): CustomerCase[] {
  const found = caseAnchor(signals, cases);
  if (found) return open(found.anchor) || won(found.anchor) ? [found.anchor] : [];
  return cases.filter(open).sort(byActivity).slice(0, MAX_CLASSIFIER_CASES);
}

/** The route for one incoming message. `answer` is null when the classifier was not asked, failed or was rejected. */
export function routeCase(signals: CaseSignals, cases: readonly CustomerCase[], answer: ClassifierAnswer | null): CaseRoute {
  const found = caseAnchor(signals, cases);
  const shown = classifierCases(signals, cases);
  // An answer about a case the classifier was not shown is no answer.
  const usable = answer && (answer.caseId === 'new' || shown.some(c => c.id === answer.caseId)) ? answer : null;
  const fresh = (rest: Partial<CaseRoute> & Pick<CaseRoute, 'routedBy' | 'confidence' | 'manualOnly' | 'basis'>): CaseRoute =>
    ({ mode: 'new', target: null, kind: 'huvud', ...rest });

  if (found) {
    const { anchor, basis } = found;
    if (anchor.completed) return fresh({ kind: 'uppfoljning', target: anchor.id, routedBy: 'rule', confidence: 1, manualOnly: false, basis });
    if (anchor.status === 'stangd') return fresh({ routedBy: 'rule', confidence: 1, manualOnly: false, basis });
    const relation = usable?.relation ?? null;
    if (won(anchor)) {
      if (relation === 'andring') {
        // An add-on hangs on the won main case: a change to a won add-on is linked to its won parent when there is one.
        const parent = anchor.kind === 'tillagg' && anchor.parentId ? cases.find(c => c.id === anchor.parentId && won(c)) : undefined;
        return fresh({ kind: 'tillagg', target: (parent ?? anchor).id, routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, basis });
      }
      if (relation === 'ny_forfragan') return fresh({ routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, basis });
      return { mode: 'keep_status', target: anchor.id, kind: anchor.kind, routedBy: 'rule', confidence: relation ? 1 : FALLBACK_CONFIDENCE, manualOnly: true, basis };
    }
    if (relation === 'ny_forfragan') {
      return fresh({ routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, suggestMerge: anchor.id, basis });
    }
    return { mode: 'join', target: anchor.id, kind: anchor.kind, routedBy: 'rule', confidence: relation ? 1 : FALLBACK_CONFIDENCE, manualOnly: !relation, basis };
  }

  if (!shown.length) return fresh({ routedBy: 'rule', confidence: 1, manualOnly: false, basis: 'none' });
  if (usable && usable.caseId !== 'new') {
    return fresh({ routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, suggestMerge: usable.caseId, basis: 'none' });
  }
  if (usable) return fresh({ routedBy: 'ai', confidence: AI_CONFIDENCE, manualOnly: true, basis: 'none' });
  return fresh({ routedBy: 'rule', confidence: FALLBACK_CONFIDENCE, manualOnly: true, suggestMerge: shown[0]!.id, basis: 'none' });
}

/** The latest quote number of a case, for the draft notice. */
export function caseNumber(cases: readonly CustomerCase[], id: string | null | undefined): string | null {
  return cases.find(c => c.id === id)?.quoteNrs.at(-1) ?? null;
}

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
