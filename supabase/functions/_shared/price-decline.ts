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

// DECLINE_ONCE (plan item 31): a declined item is told to the customer once. Later replies leave it out unless the
// customer asks about it, and never bring it up when the customer writes that it is solved elsewhere.

const TOLD_NO = /\b(inte|ej|tyvärr|kan inte|utför inte)\b/i;
const STOP = new Set(['installation', 'montering', 'byte', 'arbete', 'jobb', 'och', 'med', 'för', 'till', 'utan']);
const words = (name: string) => key(name).split(/[^a-zåäö0-9]+/).filter(w => w.length >= 4 && !STOP.has(w));

/**
 * The declined items the company has already said no to: a sent company message (from 'vv' or 'ai') with a sentence
 * that names the item (one of its distinctive words) and says no. A mention without a no (a question about it) does
 * not count, so the no is always said once.
 */
export function declineTold(choice: DeclineChoice, messages: readonly { from: string; text: string }[]): string[] {
  if (choice.all) return [];
  const sentences = messages.filter(m => m.from === 'vv' || m.from === 'ai').flatMap(m => m.text.split(/(?<=[.!?])\s+|\n+/)).map(s => s.toLowerCase());
  return choice.items.filter(name => {
    const w = words(name);
    return w.length > 0 && sentences.some(s => TOLD_NO.test(s) && w.some(x => s.includes(x)));
  });
}

/** write-reply's context lines for declined items when DECLINE_ONCE covers the channel. */
export function declinedItemsLineOnce(choice: DeclineChoice, messages: readonly { from: string; text: string }[]): string {
  if (choice.all || !choice.items.length) return '';
  const told = declineTold(choice, messages);
  const fresh = choice.items.filter(name => !told.includes(name));
  return [
    fresh.length ? declinedItemsLine({ items: fresh, all: false }) : '',
    told.length ? `INGÅR INTE (redan sagt till kunden): ${told.join(', ')}. Nämn det inte igen i det här svaret och prissätt det inte. `
      + 'Enda undantaget: frågar kunden om det i sitt senaste meddelande, svara kort att ni inte utför det. '
      + 'Skriver kunden att det är löst eller ordnat på annat håll, nämn det inte alls.' : '',
  ].filter(Boolean).join('\n');
}
