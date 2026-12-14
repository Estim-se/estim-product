// Browser-safe rules for the waiting draft (flags PERSON_DRAFT_KEEP and THANKS_NO_REPLY, parts email and whatsapp;
// SQL docs/channels/person-draft-keep.sql). write-reply keeps a person's text when the customer writes again and saves
// its own text as a suggestion in draft_person_holds; loadWorkspace reads the holds while PERSON_DRAFT_KEEP is on
// somewhere for the company. The composer (and Hem, mobile) offer the choice. No network here.
import { featurePartVisible } from './feature-flag';
import { threadChannel, type FeatureChannel } from '../../supabase/functions/_shared/feature-flag';
import { THANKS_WARNING } from '../../supabase/functions/_shared/thanks-only';

export { THANKS_WARNING };

/** One row of draft_person_holds as loadWorkspace reports it. */
export interface DraftHoldRow {
  thread_id: string;
  person_text: string;
  by_person: boolean;
  held_at: string;
  ai_text: string | null;
  ai_warnings: unknown;
  ai_at: string | null;
}

type Workspace = Parameters<typeof featurePartVisible>[0];

/** The thread's channel as a flag part, or null for a channel the flags do not cover (SMS, forms). */
export const holdPart = (ch: unknown): FeatureChannel | null => threadChannel(ch);

export function personDraftKeepOn(workspace: Workspace, ch: unknown): boolean {
  const part = holdPart(ch);
  return part !== null && featurePartVisible(workspace, 'PERSON_DRAFT_KEEP', part);
}

export function thanksNoReplyOn(workspace: Workspace, ch: unknown): boolean {
  const part = holdPart(ch);
  return part !== null && featurePartVisible(workspace, 'THANKS_NO_REPLY', part);
}

type DraftLike = { text: string; edited?: boolean | undefined; manual?: boolean | undefined; busy?: boolean | undefined } | undefined | null;

/**
 * What the box under the draft shows, or null:
 * - 'suggestion': a person's text was kept when the customer wrote again and the AI wrote a new suggestion.
 * - 'kept': a person's text was kept and no suggestion came (the price box or price choice waited); the warnings say why.
 * - 'undo': the person's text was held before "Försök igen" (or a new message emptied it) and the AI's text, or an
 *   empty draft, is shown now: the person can take their text back.
 */
export type PersonDraftBox = 'suggestion' | 'kept' | 'undo';
export function personDraftBox(on: boolean, hold: DraftHoldRow | null | undefined, draft: DraftLike): PersonDraftBox | null {
  if (!on || !hold || !hold.by_person || !draft) return null;
  if (typeof hold.ai_text === 'string') return 'suggestion';
  const same = draft.text.trim() === hold.person_text.trim();
  if (same) return draft.edited ? 'kept' : null;
  return draft.edited || draft.manual ? null : 'undo';
}

export function holdFor(holds: readonly DraftHoldRow[] | undefined | null, threadId: string): DraftHoldRow | null {
  return holds?.find((h) => h.thread_id === threadId) ?? null;
}

export function holdWarnings(hold: DraftHoldRow | null | undefined): string[] {
  return Array.isArray(hold?.ai_warnings) ? hold.ai_warnings.filter((w): w is string => typeof w === 'string') : [];
}

/** True when "Försök igen" (or a variant) would replace a person's text, which is then held first. */
export function holdBeforeRewrite(on: boolean, draft: DraftLike): boolean {
  return on && Boolean(draft && (draft.edited || draft.manual) && draft.text.trim());
}

/** Warnings without the thanks notice, which is shown on its own (and never as "change the text"). */
export function withoutThanks(warnings: readonly string[] | undefined | null): string[] {
  return (warnings ?? []).filter((w) => w !== THANKS_WARNING);
}

/** The thanks notice to show, only with the flag on for the conversation's channel. */
export function thanksNotice(on: boolean, warnings: readonly string[] | undefined | null): string | null {
  return on && (warnings ?? []).includes(THANKS_WARNING) ? THANKS_WARNING : null;
}
