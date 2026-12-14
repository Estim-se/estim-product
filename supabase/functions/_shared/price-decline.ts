// Declining work from the price box (flag PRICE_GAP_DECLINE, parts email and whatsapp; docs/feature-flags.md).
// A person can say "Vi gör inte detta" for an item that has no price, or decline the whole request. The choice comes
// from the browser to interpret-request as declined_items / decline_all (a signed-in member only, never a job), is
// kept in threads.interpretation so later customer messages keep it, and:
//   - a declined item is removed from the job (no quote line, no price box) and the reply says it is not included;
//   - a declined request gets no quote and the reply is a short, friendly no, with no amount, quote, time or advice.
// Nothing is sent without a person's approval. No imports, so the app's tests run it too.

export interface DeclineChoice { items: string[]; all: boolean }

const MAX_ITEMS = 20;
const key = (name: string) => name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** The choice in a request body, or null when the body carries none or an invalid one. */
export function parseDecline(input: { declined_items?: unknown; decline_all?: unknown } | null | undefined): DeclineChoice | null {
  if (!input || (input.declined_items === undefined && input.decline_all === undefined)) return null;
  const all = input.decline_all === true;
  if (input.decline_all !== undefined && typeof input.decline_all !== 'boolean') return null;
  const raw = input.declined_items ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_ITEMS) return null;
  const items: string[] = [];
  for (const name of raw) {
    if (typeof name !== 'string' || !name.trim() || name.length > 200) return null;
    if (!items.some(i => key(i) === key(name))) items.push(name.trim());
  }
  return all || items.length ? { items, all } : null;
}

/** The choice kept in an interpretation (empty when there is none). */
export function declinedState(interpretation: unknown): DeclineChoice {
  const i = (interpretation ?? {}) as { declined_items?: unknown; declined_all?: unknown };
  const items = Array.isArray(i.declined_items) ? i.declined_items.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : [];
  return { items, all: i.declined_all === true };
}

/** The kept choice with a new one added: items accumulate, declining the whole request stays. */
export function mergeDecline(previous: DeclineChoice, next: DeclineChoice | null): DeclineChoice {
  if (!next) return previous;
  const items = [...previous.items];
  for (const name of next.items) if (!items.some(i => key(i) === key(name))) items.push(name);
  return { items, all: previous.all || next.all };
}

/** Job items without the declined ones (matched on the item's name, case and spaces ignored). */
export function withoutDeclined<T extends { moment_name?: string | null }>(items: T[], choice: DeclineChoice): { items: T[]; removed: string[] } {
  if (choice.all) return { items: [], removed: items.map(i => i.moment_name ?? '').filter(Boolean) };
  const declined = new Set(choice.items.map(key));
  const removed: string[] = [];
  const kept = items.filter(i => {
    const out = declined.has(key(i.moment_name ?? ''));
    if (out && i.moment_name) removed.push(i.moment_name);
    return !out;
  });
  return { items: kept, removed };
}

/** The fact shown with the conversation. */
export function declineFact(choice: DeclineChoice): string | null {
  if (choice.all) return 'Förfrågan avböjd: svaret tackar nej, utan pris eller offert';
  return choice.items.length ? `Ingår inte (ni gör inte detta): ${choice.items.join(', ')}` : null;
}

/** write-reply's price line when the whole request is declined. */
export const DECLINE_ALL_LINE = 'TACKA NEJ: Företaget tar inte det här jobbet. Skriv ett kort och vänligt svar som tackar för förfrågan och säger att '
  + 'ni inte kan ta jobbet. Avsluta med en enda kort fråga om det finns något annat arbete ni kan hjälpa till med. '
  + 'Ge inga belopp, nämn ingen offert, inga tider, inget platsbesök och inga tekniska råd. Ställ inga andra frågor.';

/** write-reply's facts line when the whole request is declined. */
export const DECLINE_ALL_FACTS = 'FAKTA: Inga belopp och ingen offert i det här svaret.';

/** write-reply's context line for declined items. */
export function declinedItemsLine(choice: DeclineChoice): string {
  return !choice.all && choice.items.length
    ? `INGÅR INTE: Företaget utför inte följande. Säg kort och vänligt att det inte ingår och prissätt bara resten: ${choice.items.join(', ')}.`
    : '';
}
