// Plan item 29 (flag PRISFORM_REDRAFT): after the quote is switched to "Slutgiltig offert" an unchanged AI draft is
// rewritten when the quote is saved (real-store saveQuoteFor). A draft a person changed is never rewritten on its own;
// when it still speaks of an estimate the composer offers to rewrite it.
const ESTIMATE = /prisuppskattning|uppskattningsvis|uppskattat pris|ungefärlig|ej slutgiltig|\bcirka\b|\bca\.?\s*\d/i;

export const PRISFORM_REDRAFT_TEXT = { note: 'Utkastet nämner en prisuppskattning. Skriv om?', button: 'Skriv om' } as const;

/** True when the quote is final, a person changed the draft and its text still speaks of an estimate. */
export function estimateLeftInDraft(quote: { prisform?: string | null } | null | undefined, draft: { text: string; edited: boolean; busy?: boolean | undefined } | null | undefined): boolean {
  return Boolean(quote && quote.prisform === 'fast' && draft && draft.edited && !draft.busy && ESTIMATE.test(draft.text));
}
