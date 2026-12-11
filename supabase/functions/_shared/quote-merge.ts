// Quote keep edits (flag QUOTE_KEEP_EDITS, a channel list, empty by default): a new AI quote version starts from the
// current version instead of replacing it, so prices, quantities, added and removed lines and the line order a person
// set by hand survive the next customer message. Zero dependencies, so the Edge Functions and the tests import it.
//
//   unset or ""       -> no channel: everything is exactly as today
//   "email"           -> only email threads
//   "email,whatsapp"  -> both channels
//
// Parsed like PRICE_GAP_BOX (_shared/price-gap.ts).

export type QuoteKeepEditsChannel = 'email' | 'whatsapp';

const ALL: readonly QuoteKeepEditsChannel[] = ['email', 'whatsapp'];

export function quoteKeepEditsChannels(value: string | undefined | null): Set<QuoteKeepEditsChannel> {
  const parts = (value ?? '').toLowerCase().split(',').map(part => part.trim()).filter(Boolean);
  return new Set(ALL.filter(channel => parts.includes(channel)));
}

/** A thread's stored channel: "wa" is WhatsApp, "email" is email; every other channel is never covered. */
export function quoteKeepEditsOn(channels: ReadonlySet<QuoteKeepEditsChannel>, threadChannel: unknown): boolean {
  if (threadChannel === 'wa') return channels.has('whatsapp');
  if (threadChannel === 'email') return channels.has('email');
  return false;
}

export interface MergeLine { t: string; typ?: string; q: number; u?: string; p: number; rot?: boolean; opt?: boolean }

export const WON_QUOTE_FACT = 'Kunden har skrivit om en vunnen offert. Ändringar blir ett tillägg.';

const UNPRICED = /\s*\(Ej i prislista\)\s*$/i;

const name = (t: unknown): string => String(t ?? '').trim().toLowerCase();
const key = (l: MergeLine): string => `${l.typ ?? ''}|${name(l.t)}`;
const same = (a: MergeLine, b: MergeLine): boolean =>
  Number(a.q) === Number(b.q) && Number(a.p) === Number(b.p) && !!a.rot === !!b.rot && (a.u ?? '') === (b.u ?? '') && !!a.opt === !!b.opt;
const amount = (q: number): string => String(q).replace('.', ',');

/** Lines grouped by key, in order: two lines with the same key are matched first with first. */
function queues<T extends MergeLine>(lines: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const l of lines) {
    const k = key(l);
    const list = out.get(k);
    if (list) list.push(l); else out.set(k, [l]);
  }
  return out;
}

/**
 * The next quote version: `current` (the latest version) with the AI's `fresh` lines merged in, compared against
 * `lastAi` (the latest version the AI wrote) to tell hand edits from the AI's own lines.
 *
 * Walking `current` in order:
 *  a) unchanged since lastAi: replaced in place by fresh's line with the same key, or dropped when fresh lacks it; an
 *     unchanged "X (Ej i prislista)" that fresh lacks is replaced in place by fresh's "X" and "X · material";
 *  b) edited by hand (q, p, rot, u or opt differs from lastAi): kept, with a note when fresh's quantity differs from
 *     lastAi's; a hand-priced "X (Ej i prislista)" also keeps fresh's "X" lines out, with a note;
 *  c) not in lastAi (added by hand): kept.
 * Lines of lastAi that are gone from current (removed by hand) stay removed, with a note when fresh has them.
 * Lines of fresh that are in neither are new: inserted before the first travel line (typ "resa"), otherwise last.
 * Without current or without lastAi the result is fresh.
 */
export function mergeQuoteLines<T extends MergeLine>(
  current: readonly T[] | null | undefined, lastAi: readonly T[] | null | undefined, fresh: readonly T[],
): { lines: T[]; notes: string[] } {
  if (!Array.isArray(current) || !Array.isArray(lastAi)) return { lines: [...fresh], notes: [] };
  const ai = queues(lastAi as readonly T[]);
  const used = new Set<T>();
  const freshByKey = queues(fresh);
  const takeFresh = (k: string): T | undefined => {
    const line = freshByKey.get(k)?.shift();
    if (line) used.add(line);
    return line;
  };
  // Fresh's not yet placed "X" and "X · material" for a line named "X (Ej i prislista)".
  const priceListLines = (line: T): T[] => {
    const base = name(line.t.replace(UNPRICED, ''));
    return fresh.filter(f => !used.has(f) && (name(f.t) === base || name(f.t) === `${base} · material`));
  };
  const lines: T[] = [];
  const notes: string[] = [];
  for (const line of current as readonly T[]) {
    const k = key(line);
    const before = ai.get(k)?.shift();
    if (!before) { takeFresh(k); lines.push(line); continue; }
    if (!same(line, before)) {
      const next = takeFresh(k);
      if (next && Number(next.q) !== Number(before.q)) notes.push(`AI föreslår ${amount(Number(next.q))} ${next.u ?? ''} för ${line.t}. Kontrollera.`.replace(/\s+/g, ' '));
      // A hand-priced "X (Ej i prislista)" when the price list has since got X: the person's line stays alone and
      // they are told, instead of pricing X twice.
      if (!next && UNPRICED.test(line.t) && priceListLines(line).length) {
        priceListLines(line).forEach(f => takeFresh(key(f)));
        notes.push(`${line.t.replace(UNPRICED, '')} finns nu i prislistan men har ett pris satt för hand. Kontrollera.`);
      }
      lines.push(line);
      continue;
    }
    const next = takeFresh(k);
    if (next) { lines.push(next); continue; }
    if (UNPRICED.test(line.t)) for (const f of priceListLines(line)) { takeFresh(key(f)); lines.push(f); }
  }
  for (const [k, removed] of ai) {
    for (const line of removed) if (takeFresh(k)) notes.push(`${line.t} togs bort för hand men AI föreslår den igen. Kontrollera.`);
  }
  const added = fresh.filter(f => !used.has(f));
  if (added.length) {
    const travel = lines.findIndex(l => l.typ === 'resa');
    lines.splice(travel < 0 ? lines.length : travel, 0, ...added);
  }
  return { lines, notes };
}
