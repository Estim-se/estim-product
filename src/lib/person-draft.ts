// Browser-safe rules for the waiting draft (flag PERSON_DRAFT_KEEP, parts email and whatsapp; SQL
// docs/channels/person-draft-keep.sql). write-reply keeps a person's text when the customer writes again and saves
// its own text as a suggestion in draft_person_holds; loadWorkspace reads the holds while the flag is on for a
// channel here. The composer (and Hem, mobile) offer the choice. No network here.
import { featurePartVisible } from './feature-flag';
import { threadChannel, type FeatureChannel } from '../../supabase/functions/_shared/feature-flag';

/** One row of draft_person_holds as loadWorkspace reports it. */
export interface DraftHoldRow {
  thread_id: string;
  person_text: string;
  by_person: boolean;
  held_at: string;
  ai_text: string | null;
  ai_warnings: string[];
  ai_at: string | null;
}

type Workspace = Parameters<typeof featurePartVisible>[0];

/** The thread's channel as a flag part, or null for a channel the flag does not cover (SMS, forms). */
export const holdPart = (ch: unknown): FeatureChannel | null => threadChannel(ch);

/** What a person chooses in the box: "Använd AI:s text" ('ai'), "Behåll min text" ('discard') or "Ta tillbaka min text" ('person'). */
export type HoldChoice = 'ai' | 'discard' | 'person';

export function personDraftKeepOn(workspace: Workspace, ch: unknown): boolean {
  const part = holdPart(ch);
  return part !== null && featurePartVisible(workspace, 'PERSON_DRAFT_KEEP', part);
}

type DraftLike = { text: string; edited?: boolean | undefined; manual?: boolean | undefined; busy?: boolean | undefined } | undefined | null;
/** A message as the conversation shows it. */
export type ShownMessage = { from: string; sentAt?: string | undefined };

const ms = (value: unknown) => (typeof value === 'string' ? Date.parse(value) : NaN);
/** How far ahead of ours a provider's clock may run in the time a message carries (a WhatsApp timestamp, a mail's Date). */
const CLOCK_SKEW_MS = 10 * 60_000;
const latest = (msgs: readonly ShownMessage[], customer: boolean) => Math.max(-Infinity, ...msgs
  .filter((m) => (customer ? m.from === 'kund' : m.from === 'vv' || m.from === 'ai'))
  .map((m) => ms(m.sentAt)).filter(Number.isFinite));

/**
 * Whether a hold still belongs to what the conversation shows now (the Edge rule holdApplies, as far as the sent
 * times allow): it was made by the latest customer message or after it, and nobody in the company has written since.
 * A hold from an earlier customer message, or one the company already answered, shows nothing.
 */
export function holdIsFresh(hold: Pick<DraftHoldRow, 'held_at'>, msgs: readonly ShownMessage[]): boolean {
  const at = ms(hold.held_at);
  if (!Number.isFinite(at)) return false;
  const customer = latest(msgs, true);
  if (!Number.isFinite(customer) || at < customer - CLOCK_SKEW_MS) return false;
  return at > latest(msgs, false);
}

export type PersonDraftKind = 'suggestion' | 'kept' | 'undo';
export interface PersonDraftInfo {
  kind: PersonDraftKind;
  /** The person's text the hold keeps. */
  personText: string;
  /** The AI's new text when there is one. */
  suggestion: string | null;
  /** Why no reply could be written (the price box or the price choice waited), or the suggestion's own warnings. */
  warnings: string[];
}

/**
 * What the box under the draft shows, or null. Only a person's hold, only while it is fresh (holdIsFresh):
 * - 'suggestion': the person's text is in the draft and the AI wrote a new one.
 * - 'kept': the person's text is in the draft and no suggestion came; the warnings say why.
 * - 'undo': the person's text is not in the draft (the job failed or has not put it back, or the AI wrote a new text
 *   after "Försök igen"): beside the AI's untouched text, or an empty draft, it can be taken back. Beside a text a
 *   person wrote since, nothing is offered.
 */
export function personDraftBox(on: boolean, hold: DraftHoldRow | null | undefined, draft: DraftLike, msgs: readonly ShownMessage[] = []): PersonDraftInfo | null {
  if (!on || !hold || hold.by_person !== true || !draft || typeof hold.person_text !== 'string' || !hold.person_text.trim() || !holdIsFresh(hold, msgs)) return null;
  const suggestion = typeof hold.ai_text === 'string' && hold.ai_text.trim() ? hold.ai_text : null;
  const warnings = holdWarnings(hold);
  const info = { personText: hold.person_text, suggestion, warnings };
  if (draft.text.trim() !== hold.person_text.trim()) {
    return draft.edited || draft.manual ? null : { kind: 'undo', ...info };
  }
  if (suggestion) return { kind: 'suggestion', ...info };
  return warnings.length && draft.edited ? { kind: 'kept', ...info } : null;
}

export function holdFor(holds: readonly DraftHoldRow[] | undefined | null, threadId: string): DraftHoldRow | null {
  return holds?.find((h) => h.thread_id === threadId) ?? null;
}

/** The suggestion's warnings; anything that is not a list of strings reads as none. */
export function holdWarnings(hold: Pick<DraftHoldRow, 'ai_warnings'> | null | undefined): string[] {
  return Array.isArray(hold?.ai_warnings) ? hold.ai_warnings.filter((w): w is string => typeof w === 'string') : [];
}

/** True when "Försök igen" (or a variant) would replace a person's text, which is then held first. */
export function holdBeforeRewrite(on: boolean, draft: DraftLike): boolean {
  return on && Boolean(draft && (draft.edited || draft.manual) && draft.text.trim());
}

/** Said when the hold was refused, so the person knows why nothing was rewritten and that their text is intact. */
export const HOLD_REFUSED = 'Din text är oförändrad. AI:n skrev inte om, texten kunde inte sparas först.';
