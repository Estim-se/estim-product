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

/** Which price applies to an item a person priced by hand that the price list also has. */
export type PriceUse = 'hand' | 'list';
/** `hand` is the person's "X (Ej i prislista)" line, `list` the price list's lines for X ("X", "X · material"). */
export interface PriceConflict<T extends MergeLine = MergeLine> { name: string; hand: T; list: T[] }

/** The draft warning write-reply saves per item while a person has not chosen a price. */
export const PRICE_CHOICE_PREFIX = 'Välj pris: ';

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
 * `lastAi` (the AI's own lines from its previous run) to tell hand edits from the AI's own lines.
 *
 * Walking `current` in order:
 *  a) unchanged since lastAi: replaced in place by fresh's line with the same key, or dropped when fresh lacks it; an
 *     unchanged "X (Ej i prislista)" that fresh lacks is replaced in place by fresh's "X" and "X · material";
 *  b) edited by hand (q, p, rot, u or opt differs from lastAi): kept, with a note when fresh's quantity differs from
 *     lastAi's;
 *  c) not in lastAi (added by hand): kept.
 * A kept "X (Ej i prislista)" when fresh has X from the price list would price X twice:
 *  - without a price (0 kr) it is replaced in place by the price list's lines;
 *  - with a price set by hand, `choices[x]` decides: "list" replaces it in place, "hand" keeps it alone (reported in
 *    `kept`), and without a choice it is kept alone and reported in `conflicts` for a person to choose.
 * With `opts.editedChoice` (flag QUOTE_EDIT_CHOICE) case b) asks too: an edited line that fresh has with another
 * quantity or price follows `choices[its name]` ("list" takes fresh's line, "hand" keeps it and reports it in `kept`),
 * and without a choice it is kept and reported in `conflicts`.
 * Lines of lastAi that are gone from current (removed by hand) stay removed, with a note when fresh has them.
 * Lines of fresh that are in neither are new: inserted before the first travel line (typ "resa"), otherwise last.
 * Without current or without lastAi the result is fresh.
 */
export function mergeQuoteLines<T extends MergeLine>(
  current: readonly T[] | null | undefined, lastAi: readonly T[] | null | undefined, fresh: readonly T[],
  choices: Readonly<Record<string, PriceUse>> = {},
  opts: { editedChoice?: boolean } = {},
): { lines: T[]; notes: string[]; conflicts: PriceConflict<T>[]; kept: PriceConflict<T>[] } {
  if (!Array.isArray(current) || !Array.isArray(lastAi)) return { lines: [...fresh], notes: [], conflicts: [], kept: [] };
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
  const conflicts: PriceConflict<T>[] = [];
  const kept: PriceConflict<T>[] = [];
  // A line the walk keeps as the person's. True when it was an "X (Ej i prislista)" that met the price list's X.
  const meetsPriceList = (line: T): boolean => {
    if (!UNPRICED.test(line.t)) return false;
    const list = priceListLines(line);
    if (!list.length) return false;
    // The price list's lines are placed (or left out) here, and are not "removed by hand" either.
    for (const f of list) { takeFresh(key(f)); ai.get(key(f))?.shift(); }
    const item = line.t.replace(UNPRICED, '').trim();
    const use = choices[name(item)];
    if (!(Number(line.p) > 0) || use === 'list') { lines.push(...list); return true; }
    (use === 'hand' ? kept : conflicts).push({ name: item, hand: line, list });
    lines.push(line);
    return true;
  };
  for (const line of current as readonly T[]) {
    const k = key(line);
    const before = ai.get(k)?.shift();
    if (!before) { if (!takeFresh(k) && meetsPriceList(line)) continue; lines.push(line); continue; }
    if (!same(line, before)) {
      const next = takeFresh(k);
      // QUOTE_EDIT_CHOICE: a line whose hours, quantity or price a person changed, that the AI's new version prices
      // differently, is a hand price too: a person chooses between it and the price list's line, as for "Ej i prislista".
      if (opts.editedChoice && next && !same(line, next)) {
        const use = choices[name(line.t)];
        if (use === 'list') { lines.push(next); continue; }
        (use === 'hand' ? kept : conflicts).push({ name: line.t.trim(), hand: line, list: [next] });
        lines.push(line);
        continue;
      }
      if (next && Number(next.q) !== Number(before.q)) notes.push(`AI föreslår ${amount(Number(next.q))} ${next.u ?? ''} för ${line.t}. Kontrollera.`.replace(/\s+/g, ' '));
      if (!next && meetsPriceList(line)) continue;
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
  return { lines, notes, conflicts, kept };
}

// ---------------------------------------------------------------------------------------------------------------
// What interpret-request keeps in the thread's saved interpretation between runs. Members can edit the interpretation
// like the quote itself, so everything is read defensively.

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

function asLine(raw: unknown): MergeLine | null {
  if (!raw || typeof raw !== 'object') return null;
  const l = raw as Record<string, unknown>;
  if (typeof l['t'] !== 'string' || !l['t'].trim()) return null;
  return {
    t: l['t'], q: num(l['q']), p: num(l['p']),
    ...(typeof l['typ'] === 'string' ? { typ: l['typ'] } : {}), ...(typeof l['u'] === 'string' ? { u: l['u'] } : {}),
    ...(typeof l['rot'] === 'boolean' ? { rot: l['rot'] } : {}), ...(typeof l['opt'] === 'boolean' ? { opt: l['opt'] } : {}),
  };
}

const field = (interpretation: unknown, name: string): unknown =>
  interpretation && typeof interpretation === 'object' && !Array.isArray(interpretation) ? (interpretation as Record<string, unknown>)[name] : undefined;

/** The AI's own lines from its previous run (`quote_ai_lines`), or null when that run stored none. */
export function aiQuoteLines(interpretation: unknown): MergeLine[] | null {
  const raw = field(interpretation, 'quote_ai_lines');
  if (!Array.isArray(raw)) return null;
  const lines = raw.map(asLine);
  return lines.every((l): l is MergeLine => l !== null) ? lines : null;
}

function conflictList(raw: unknown): PriceConflict[] {
  if (!Array.isArray(raw)) return [];
  const out: PriceConflict[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const hand = asLine(e['hand']);
    const list = Array.isArray(e['list']) ? e['list'].map(asLine).filter((l): l is MergeLine => l !== null) : [];
    const item = typeof e['name'] === 'string' ? e['name'].trim() : '';
    if (item && hand && list.length && !out.some(c => name(c.name) === name(item))) out.push({ name: item, hand, list });
  }
  return out;
}

/** Items waiting for a person's choice (`price_conflicts`): while any is left, write-reply writes no draft. */
export function priceConflicts(interpretation: unknown): PriceConflict[] {
  return conflictList(field(interpretation, 'price_conflicts'));
}

/** Items where the person chose their own price (`price_kept`), with the price list's lines they can switch to. */
export function priceKept(interpretation: unknown): PriceConflict[] {
  return conflictList(field(interpretation, 'price_kept'));
}

/** The choices made so far in this conversation (`price_choices`), by item name in lower case. */
export function priceChoices(interpretation: unknown): Record<string, PriceUse> {
  const raw = field(interpretation, 'price_choices');
  const out: Record<string, PriceUse> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (name(k) && (v === 'hand' || v === 'list')) out[name(k)] = v;
  return out;
}

/**
 * A choice sent by a person: one `{ name, use }` or a list of them. Returns the choices by name in lower case, or null
 * when anything is malformed or names an item this conversation has no choice for (`allowed`, any letter case).
 */
export function parsePriceChoice(input: unknown, allowed: readonly string[]): Record<string, PriceUse> | null {
  const entries = Array.isArray(input) ? input : [input];
  if (!entries.length || entries.length > 50) return null;
  const ok = new Set(allowed.map(name));
  const out: Record<string, PriceUse> = {};
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') return null;
    const e = entry as Record<string, unknown>;
    const item = typeof e['name'] === 'string' ? name(e['name']) : '';
    if (!item || !ok.has(item) || (e['use'] !== 'hand' && e['use'] !== 'list')) return null;
    out[item] = e['use'];
  }
  return out;
}

export function priceChoiceWarnings(conflicts: readonly { name: string }[]): string[] {
  return conflicts.map(c => PRICE_CHOICE_PREFIX + c.name);
}

/** The item names in a draft's saved "Välj pris" warnings, in order, each once. */
export function priceChoiceNames(warnings: readonly unknown[] | undefined | null): string[] {
  const out: string[] = [];
  for (const w of warnings ?? []) {
    if (typeof w !== 'string' || !w.startsWith(PRICE_CHOICE_PREFIX)) continue;
    const item = w.slice(PRICE_CHOICE_PREFIX.length).trim();
    if (item && !out.includes(item)) out.push(item);
  }
  return out;
}

/** A conflict's two prices excl. VAT as the quote counts them, for the box, the popup and the mail. */
export interface PriceChoiceSums {
  name: string;
  hand: { quantity: number; unit: string; price: number; sum: number };
  list: { hours: number; rate: number; material: number; sum: number };
}

export function priceChoiceSums(c: PriceConflict): PriceChoiceSums {
  const total = (l: MergeLine) => num(l.q) * num(l.p);
  const workLines = c.list.filter(l => l.typ !== 'material');
  const hours = workLines.reduce((n, l) => n + num(l.q), 0);
  const workSum = workLines.reduce((n, l) => n + total(l), 0);
  return {
    name: c.name,
    hand: { quantity: num(c.hand.q), unit: c.hand.u ?? 'st', price: num(c.hand.p), sum: total(c.hand) },
    list: { hours, rate: hours > 0 ? workSum / hours : 0, material: c.list.filter(l => l.typ === 'material').reduce((n, l) => n + total(l), 0), sum: c.list.reduce((n, l) => n + total(l), 0) },
  };
}

const sek = (n: number): string => `${Math.round(n).toLocaleString('sv-SE').replace(/\s/g, ' ')} kr`;
const count = (n: number): string => (Math.round(n * 100) / 100).toLocaleString('sv-SE').replace(/\s/g, ' ');

/** A sum as the box, the popup and the mail show it: "1 250 kr". */
export const priceSum = sek;

/** "1 st x 900 kr": how the person's price is counted. */
export function handPriceText(row: PriceChoiceSums): string {
  return `${count(row.hand.quantity)} ${row.hand.unit} x ${sek(row.hand.price)}`;
}

/** "2 tim x 500 kr + material 250 kr": how the price list's price is counted. */
export function listPriceText(row: PriceChoiceSums): string {
  const parts: string[] = [];
  if (row.list.hours > 0) parts.push(`${count(row.list.hours)} tim x ${sek(row.list.rate)}`);
  if (row.list.material > 0) parts.push(`material ${sek(row.list.material)}`);
  return parts.join(' + ');
}
