// After two email threads are merged (server flag MERGE_REDRAFT, off by default): what happens to the draft of the
// thread that is kept. The merge itself never touches drafts beyond discarding the merged-away one, so the kept draft
// may answer only part of the conversation. Browser-safe and pure; real-store acts on the result. A redraft runs the
// same user-initiated AI path as "Försök igen", which writes a draft and never sends.
import { canUseAiDraft } from './can-use-ai-draft';

export type MergeRedraft = 'redraft' | 'keep-edited' | 'none';

export const MERGE_REDRAFT_TOAST = 'Trådarna är sammanslagna. AI:n skriver ett nytt utkast för hela konversationen.';
export const MERGE_KEPT_EDITED_TOAST = 'Trådarna är sammanslagna. Ditt redigerade utkast behölls – kontrollera att det stämmer överens med den hopslagna konversationen.';

/** A draft a person wrote or changed is theirs: it is never replaced. */
export const personWroteDraft = (draft: { text: string; edited: boolean; manual?: boolean | undefined } | undefined) =>
  Boolean(draft && draft.text.trim() && (draft.edited || draft.manual));

/**
 * redraft: the customer wrote last and the kept draft is the AI's own (or missing), so a new one is written from the
 * whole conversation. keep-edited: a person's draft stays as it is. none: nothing to answer, the AI is busy, or a
 * thread with a quote has no draft to rewrite (the reply writer needs one, as "Försök igen" does).
 */
export function mergeRedraft(messages: readonly { from: string }[], draft: { text: string; edited: boolean; manual?: boolean | undefined; busy?: boolean | undefined } | undefined, hasQuote = false): MergeRedraft {
  if (!canUseAiDraft(messages) || draft?.busy || (hasQuote && !draft)) return 'none';
  return personWroteDraft(draft) ? 'keep-edited' : 'redraft';
}
