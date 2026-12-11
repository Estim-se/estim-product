// Price gap (flag PRICE_GAP_BOX, a channel list, empty by default): a job item without a price in the company's price
// list must not get an AI-written reply, because the quote then carries "X (Ej i prislista)" at 0 kr and the reply
// would quote a total that leaves X out. Zero dependencies, so the Edge Functions and the tests import it.
//
//   unset or ""       -> no channel: everything is exactly as today
//   "email"           -> only email threads
//   "email,whatsapp"  -> both channels
//
// Parsed like CHANNEL_AUTOREPLY (_shared/channel-autoreply-flag.ts), but without its "1" = all shortcut.

export const PRICE_GAP_PREFIX = "Pris saknas: ";

export type PriceGapChannel = 'email' | 'whatsapp';

const ALL: readonly PriceGapChannel[] = ['email', 'whatsapp'];

export function priceGapChannels(value: string | undefined | null): Set<PriceGapChannel> {
  const parts = (value ?? '').toLowerCase().split(',').map(part => part.trim()).filter(Boolean);
  return new Set(ALL.filter(channel => parts.includes(channel)));
}

/** A thread's stored channel: "wa" is WhatsApp, "email" is email; every other channel is never covered. */
export function priceGapOn(channels: ReadonlySet<PriceGapChannel>, threadChannel: unknown): boolean {
  if (threadChannel === 'wa') return channels.has('whatsapp');
  if (threadChannel === 'email') return channels.has('email');
  return false;
}

export interface MissingPriceItem { name: string; quantity: number; unit: string }

const linked = (id: unknown): boolean => typeof id === 'string' && id.trim() !== '';

/**
 * The job items that are not linked to the price list. Only a missing moment_id counts: WhatsApp can link an item
 * after validation (stabiliseMoments) and leave an older not_in_price_list: true behind. Reads `items` only, so
 * WhatsApp's unverified_items never count.
 */
export function missingPriceItems(interpretation: unknown): MissingPriceItem[] {
  const items = interpretation && typeof interpretation === 'object' ? (interpretation as { items?: unknown }).items : null;
  if (!Array.isArray(items)) return [];
  const out: MissingPriceItem[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (linked(item['moment_id'])) continue;
    out.push({
      name: typeof item['moment_name'] === 'string' ? item['moment_name'].trim() : '',
      quantity: typeof item['quantity'] === 'number' && Number.isFinite(item['quantity']) ? item['quantity'] : 0,
      unit: typeof item['unit'] === 'string' ? item['unit'] : '',
    });
  }
  return out;
}

export function priceGapWarnings(items: readonly MissingPriceItem[]): string[] {
  return items.map(item => PRICE_GAP_PREFIX + item.name);
}

/** The item names in a draft's saved warnings, in order, each once. */
export function priceGapNames(warnings: readonly unknown[] | undefined | null): string[] {
  const out: string[] = [];
  for (const w of warnings ?? []) {
    if (typeof w !== 'string' || !w.startsWith(PRICE_GAP_PREFIX)) continue;
    const name = w.slice(PRICE_GAP_PREFIX.length).trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

const key = (name: unknown): string => typeof name === 'string' ? name.trim().toLowerCase().replace(/\s+/g, ' ') : '';

/**
 * An item without moment_id whose moment_name equals a catalog moment's name (trimmed, lower case, runs of whitespace
 * collapsed) gets that moment's id. A name that two catalog moments share is not linked: either would be a guess.
 * Every other item is returned unchanged.
 */
export function matchCatalogByName<T extends { moment_id?: string | null; moment_name?: unknown }>(
  items: readonly T[], catalog: readonly { id: string; name: string }[],
): T[] {
  const byName = new Map<string, string | null>();
  for (const moment of catalog) {
    const k = key(moment.name);
    if (!k) continue;
    byName.set(k, byName.has(k) ? null : moment.id);
  }
  return items.map(item => {
    if (linked(item.moment_id)) return item;
    const id = byName.get(key(item.moment_name));
    return id ? { ...item, moment_id: id } : item;
  });
}
