// IP-H: which box stands at the draft ("Gör ni detta?", the price box or the price choice), for the composer, Hem and
// the phone view alike. The names come from the empty draft write-reply saved, as before; with PERSON_DRAFT_KEEP they
// can also come from the hold, when write-reply kept a person's text and put the box's warnings in the hold instead
// (C1.10). The box then stands above the person's text, which is never changed. Pure; no network.
import { canUseAiDraft } from './can-use-ai-draft';
import { jobAskVisible } from './job-bank';
import { activeNamed, priceGapVisible } from './price-gap';
import { priceChoiceVisible } from './price-choice';
import { holdFor, personDraftBox, personDraftKeepOn, type DraftHoldRow, type ShownMessage } from './person-draft';
import type { featurePartVisible } from './feature-flag';

type WorkspaceLike = Parameters<typeof featurePartVisible>[0] & {
  data?: {
    priceGapChannels?: readonly string[] | null | undefined;
    quoteKeepEditsChannels?: readonly string[] | null | undefined;
    draftHolds?: readonly DraftHoldRow[] | null | undefined;
    moments?: readonly { name?: string | null; active?: boolean | null }[] | null | undefined;
  } | null | undefined;
  realStore?: { boxValues?: { get: <T>(key: string) => T | undefined } | undefined } | null | undefined;
};

/**
 * The store's mark that a box above a person's text was answered for this hold (realStore.boxValues). The hold's
 * warnings are not rewritten when no reply is written, so without the mark the same box would come back after the
 * reload, and with PRICE_BEFORE_NEW_JOB keep Skicka locked until the customer wrote again.
 */
export const settledHoldKey = (threadId: string, heldAt: string) => `settled-hold\u0001${threadId}\u0001${heldAt}`;
type DraftLike = { text: string; edited?: boolean | undefined; manual?: boolean | undefined; warn?: readonly string[] | undefined } | undefined | null;

export interface DraftBoxes {
  /** "Gör ni detta?" (JOB_BANK). */
  jobAsk: string[];
  /** "Pris saknas" (PRICE_GAP_BOX); empty while jobAsk has names. */
  gap: string[];
  /** "Välj pris" (QUOTE_KEEP_EDITS); empty while gap has names. */
  choice: string[];
  /** The names came from a person's hold: the box stands above the person's text instead of in place of the draft. */
  overPerson: boolean;
}

const NONE: DraftBoxes = { jobAsk: [], gap: [], choice: [], overPerson: false };

function pick(workspace: WorkspaceLike, ch: unknown, draft: DraftLike): Omit<DraftBoxes, 'overPerson'> {
  const jobAsk = jobAskVisible(workspace as never, ch, draft as never);
  const gap = !jobAsk.length ? priceGapVisible(workspace?.data?.priceGapChannels, ch, draft as never) : [];
  const choice = !gap.length ? priceChoiceVisible(workspace?.data?.quoteKeepEditsChannels, ch, draft as never) : [];
  return { jobAsk, gap, choice };
}

/**
 * The boxes for a draft. `messages` decide whether the AI may write (the conversation's, under CASES); the thread's
 * own messages decide whether a hold is still fresh. Every flag off: exactly the empty-draft rule of before.
 */
export function draftBoxes(
  workspace: WorkspaceLike,
  thread: { id: string; ch: unknown; msgs: readonly ShownMessage[] },
  draft: DraftLike,
  messages: readonly { from: string }[] = thread.msgs,
): DraftBoxes {
  if (!draft || !canUseAiDraft(messages)) return NONE;
  const own = pick(workspace, thread.ch, draft);
  if (own.jobAsk.length || own.gap.length || own.choice.length) return { ...own, overPerson: false };
  // PERSON_DRAFT_KEEP: the person's text is in the draft and no suggestion came; the hold's warnings say why.
  const hold = holdFor(workspace?.data?.draftHolds, thread.id);
  const info = personDraftBox(personDraftKeepOn(workspace, thread.ch), hold, draft, thread.msgs);
  if (info?.kind !== 'kept' || !hold) return NONE;
  // Answered in this visit: the box does not come back for this hold.
  if (workspace?.realStore?.boxValues?.get<boolean>(settledHoldKey(thread.id, hold.held_at))) return NONE;
  const held = pick(workspace, thread.ch, { text: '', warn: info.warnings });
  // A price the list now has (saved here or elsewhere) is not missing any more.
  const gap = held.gap.filter(name => !activeNamed(name, workspace?.data?.moments));
  const out = { ...held, gap, choice: gap.length ? [] : held.choice };
  return out.jobAsk.length || out.gap.length || out.choice.length ? { ...out, overPerson: true } : NONE;
}
