// Browser-safe rules for the price choice (flag QUOTE_KEEP_EDITS). When a person priced "X (Ej i prislista)" by hand
// in the quote and the price list later gets X, write-reply saves an empty draft with "Välj pris: X". The box lets a
// person choose which price applies; the choice is kept for the conversation. Afterwards the quote drawer offers
// "Ersätt" on a line kept at the person's price. No network here: the store reruns the request.
import {
  PRICE_CHOICE_PREFIX, handPriceText, listPriceText, priceChoiceNames, priceChoiceSums, priceConflicts, priceKept, priceSum, quoteKeepEditsOn,
  type PriceChoiceSums, type PriceUse, type QuoteKeepEditsChannel,
} from '../../supabase/functions/_shared/quote-merge';

export { PRICE_CHOICE_PREFIX, handPriceText, listPriceText, priceChoiceNames, priceSum };
export type { PriceChoiceSums, PriceUse };

const key = (name: string) => name.trim().toLowerCase();

/** True when the server's QUOTE_KEEP_EDITS channel list covers the conversation's channel. */
export function priceChoiceCovered(channels: readonly string[] | undefined | null, threadChannel: unknown): boolean {
  if (!channels?.length) return false;
  return quoteKeepEditsOn(new Set(channels.filter((c): c is QuoteKeepEditsChannel => c === 'email' || c === 'whatsapp')), threadChannel);
}

/** Warnings without the "Välj pris" lines (the box shows those itself). */
export function withoutPriceChoice(warnings: readonly string[] | undefined | null): string[] {
  return (warnings ?? []).filter(w => !w.startsWith(PRICE_CHOICE_PREFIX));
}

/**
 * The item names the box asks about, or none. Only when the server said the flag covers the conversation's channel and
 * the draft is the empty, untouched one write-reply saved: any text, a person's edit or a hand-started message hides it.
 */
export function priceChoiceVisible(
  channels: readonly string[] | undefined | null,
  threadChannel: unknown,
  draft: { text: string; edited?: boolean; manual?: boolean; warn?: readonly string[] } | undefined | null,
): string[] {
  if (!draft || !priceChoiceCovered(channels, threadChannel)) return [];
  if (draft.text.trim() || draft.edited || draft.manual) return [];
  return priceChoiceNames(draft.warn);
}

/** The two prices per name the box asks about, from the saved interpretation; a name it does not hold is left out. */
export function priceChoiceRows(names: readonly string[], interpretation: unknown): PriceChoiceSums[] {
  const conflicts = priceConflicts(interpretation);
  return names.flatMap(name => {
    const c = conflicts.find(x => key(x.name) === key(name));
    return c ? [priceChoiceSums(c)] : [];
  });
}

/**
 * The quote lines kept at the person's own price, by line title in lower case ("x (ej i prislista)"), with the price
 * list's price they can be replaced with. None when the flag does not cover the conversation's channel.
 */
export function replaceableLines(channels: readonly string[] | undefined | null, threadChannel: unknown, interpretation: unknown): Map<string, PriceChoiceSums> {
  const out = new Map<string, PriceChoiceSums>();
  if (!priceChoiceCovered(channels, threadChannel)) return out;
  for (const c of priceKept(interpretation)) out.set(key(c.hand.t), priceChoiceSums(c));
  return out;
}

/** The row to offer "Ersätt" on: the title matches and the line still carries the price the person chose. */
export function replaceableFor(line: { t: string; q: number; p: number }, rows: ReadonlyMap<string, PriceChoiceSums>): PriceChoiceSums | null {
  const row = rows.get(key(line.t));
  if (!row) return null;
  return { ...row, hand: { ...row.hand, quantity: line.q, price: line.p, sum: line.q * line.p } };
}

/** Choosing is offered only when every item has a choice. */
export function priceChoiceReady(rows: readonly PriceChoiceSums[], picks: Readonly<Record<string, PriceUse | undefined>>): boolean {
  return rows.length > 0 && rows.every(r => picks[r.name] === 'hand' || picks[r.name] === 'list');
}

export function priceChoicePayload(rows: readonly PriceChoiceSums[], picks: Readonly<Record<string, PriceUse | undefined>>): { name: string; use: PriceUse }[] {
  return rows.flatMap(r => { const use = picks[r.name]; return use ? [{ name: r.name, use }] : []; });
}
