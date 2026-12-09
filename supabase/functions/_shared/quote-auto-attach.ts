// Auto-attach the quote to the AI draft (server flag QUOTE_AUTO_ATTACH, off by default; read only by write-reply).
// When the reply must contain a price (needsPrice in write-reply: priceNeeded in reply-policy.ts, i.e. the first
// price or a changed one) the saved draft gets the same label a person adds with Bifoga in the quote panel.
// Pure: no database, no environment.
import { calc, type Quote } from "./calc.ts";

export function isQuoteAutoAttachEnabled(flagValue: string | undefined | null): boolean {
  const v = (flagValue ?? "").trim().toLowerCase();
  return v === "true" || v === "1";
}

/** The label Bifoga saves in drafts.attachments (src/components/estim/quote-drawer.tsx). */
export function quoteAttachmentLabel(nr: string | number): string {
  return `Offert #${nr}`;
}

/** True when this reply carries a price from a priced quote, so the quote belongs with it. */
export function shouldAttachQuote(enabled: boolean, needsPrice: boolean, quote: Quote | null | undefined): quote is Quote {
  return enabled && needsPrice && Boolean(quote) && String(quote?.nr ?? "").trim() !== "" && calc(quote as Quote).inkl > 0;
}

/** The draft's attachments with the quote added once; everything already there is kept, in order. */
export function withQuoteAttachment(existing: unknown, quote: Quote): string[] {
  const kept = Array.isArray(existing) ? existing.filter((a): a is string => typeof a === "string") : [];
  const label = quoteAttachmentLabel(quote.nr);
  return kept.includes(label) ? kept : [...kept, label];
}

/** Null means omit the attachments column on save, preserving the person's current attachments. */
export async function rereadQuoteAttachments(
  read: () => PromiseLike<{ data: { attachments: unknown } | null; error: unknown }>,
  quote: Quote,
  logStage: (stage: string) => void,
): Promise<string[] | null> {
  try {
    const current = await read();
    if (!current.error) return withQuoteAttachment(current.data?.attachments, quote);
  } catch {
    // Transport failures follow the same fallback as database errors; never log their contents.
  }
  logStage("draft_attachments_reread_failed");
  return null;
}
