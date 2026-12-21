// Browser-safe rules for the price box (flag PRICE_GAP_BOX). write-reply saves an empty draft with "Pris saknas: X"
// when a job item has no price; the box lets a person give X a price, saves it to the price list and reruns the
// request. No network here: the box component saves, the store reruns.
import {
  PRICE_GAP_PREFIX, missingPriceItems, priceGapNames, priceGapOn, type PriceGapChannel,
} from '../../supabase/functions/_shared/price-gap';

export { PRICE_GAP_PREFIX, priceGapNames };

export interface PriceGapRow { name: string; unit: string; hours: string; material: string; rot: boolean }
export interface PriceGapSource { kind: 'utkast'; thread_id: string; date: string }

/** Warnings without the "Pris saknas" lines (the box shows those itself). */
export function withoutPriceGap(warnings: readonly string[] | undefined | null): string[] {
  return (warnings ?? []).filter(w => !w.startsWith(PRICE_GAP_PREFIX));
}

/**
 * The names the box asks for, or none. Only when the server said the flag covers the conversation's channel and the
 * draft is the empty, untouched one write-reply saved: any text, a person's edit or a hand-started message hides it.
 */
export function priceGapVisible(
  channels: readonly string[] | undefined | null,
  threadChannel: unknown,
  draft: { text: string; edited?: boolean; manual?: boolean; warn?: readonly string[] } | undefined | null,
): string[] {
  if (!draft || !channels?.length) return [];
  const set = new Set(channels.filter((c): c is PriceGapChannel => c === 'email' || c === 'whatsapp'));
  if (!priceGapOn(set, threadChannel)) return [];
  if (draft.text.trim() || draft.edited || draft.manual) return [];
  return priceGapNames(draft.warn);
}

const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** One row per name; the unit comes from the interpreted job item with the same name, else "st". */
export function priceGapRows(names: readonly string[], interpretation: unknown): PriceGapRow[] {
  const items = missingPriceItems(interpretation);
  return names.map(name => {
    const unit = items.find(i => key(i.name) === key(name))?.unit.trim();
    return { name, unit: unit || 'st', hours: '', material: '', rot: true };
  });
}

/** A typed amount: Swedish decimal comma and spaces allowed; anything else, or a negative number, is 0. */
export function amount(value: string): number {
  const n = Number(value.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * IP-H (IR 9): a typed sum of money as people write it. Spaces of any kind are ignored, a leading "kr"/"SEK" and a
 * trailing "kr", "kr.", "SEK", ":-", ",-" or ".-". A dot or a comma before exactly three digits groups thousands
 * when the first group is not 0 ("13.000", "13,000", "1.234.567" and "13.000,50" read as 13000, 13000, 1234567 and
 * 13000.5; "0,500" stays 0.5). Anything else, or a negative number, is 0, as amount().
 */
export function moneyAmount(value: string): number {
  let v = value.replace(/[\s\u00a0\u202f]/g, '').replace(/^(?:kr|sek)/i, '').replace(/(?:kr\.?|sek|:-|,-|\.-)$/i, '');
  if (/^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(v)) v = v.replace(/\./g, '');
  else if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(v)) v = v.replace(/,/g, '');
  return amount(v);
}

/** IP-H: the price list already has an active item with this name (trimmed, lower case): a new one would never link. */
export function activeNamed(name: string, moments: readonly { name?: string | null; active?: boolean | null }[] | undefined | null): boolean {
  return (moments ?? []).some(m => m.active && typeof m.name === 'string' && key(m.name) === key(name));
}

/** IP-H: what a box says when its save went through but the rerun did not, or nothing could start. */
export const BOX_RUN_TEXT = {
  busy: 'AI:n arbetar med konversationen. Försök igen om en stund.',
  aiFailed: (saved: string) => `${saved} sparades men AI:n kunde inte skriva svaret. Skriv svaret själv eller försök igen.`,
  readFailed: (saved: string) => `${saved} sparades men förfrågan kunde inte läsas om. Försök igen.`,
  refused: (saved: string) => `${saved} sparades. Din text är oförändrad.`,
  /** Over a person's text (PERSON_DRAFT_KEEP): no reply is written, the text stays. */
  keepsText: 'Din text ändras inte.',
  alreadyListed: (names: readonly string[]) => `${names.join(', ')} fanns redan i prislistan, så priset ändrades inte. Ändra det under Inställningar → Priser.`,
} as const;

/**
 * The box's message for a rejected resolvePriceGap, or null when the save itself failed (the box says that).
 * `saved` names what was saved ("Priserna", "Svaret"); `wrote` is whether a reply was to be written.
 */
export function boxRunError(e: unknown, saved: string, wrote: boolean): string | null {
  const m = e instanceof Error ? e.message : '';
  if (m === 'busy') return BOX_RUN_TEXT.busy;
  if (m === 'ai_failed') return wrote ? BOX_RUN_TEXT.aiFailed(saved) : BOX_RUN_TEXT.readFailed(saved);
  if (m === 'refused') return BOX_RUN_TEXT.refused(saved);
  return null;
}

/**
 * IP-H: a typed price for an item the list already has as active (saved before, perhaps by a save whose answer was
 * lost) is not saved again; true when the typed values differ from the listed ones, so the box can say so.
 */
export function differsFromListed(row: PriceGapRow, moments: readonly { name?: string | null; active?: boolean | null; hours_per_unit?: number | string | null; material_per_unit_ex_vat?: number | string | null }[] | undefined | null): boolean {
  const m = (moments ?? []).find(x => x.active && typeof x.name === 'string' && key(x.name) === key(row.name));
  if (!m) return false;
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
  return num(m.hours_per_unit) !== amount(row.hours) || num(m.material_per_unit_ex_vat) !== moneyAmount(row.material);
}

/** Price per unit excl. VAT, as the quote will count it: hours x the company's hourly rate + material. */
export function unitPricePreview(hours: string, material: string, hourlyRate: number): number {
  return amount(hours) * (Number.isFinite(hourlyRate) && hourlyRate > 0 ? hourlyRate : 0) + moneyAmount(material);
}

/** Saving is offered only when every row has hours or material above 0. */
export function priceGapReady(rows: readonly PriceGapRow[]): boolean {
  return rows.length > 0 && rows.every(r => amount(r.hours) > 0 || moneyAmount(r.material) > 0);
}

/** The role most active price-list items carry (first in the list on a tie); none without active items. */
export function commonRole(moments: readonly { role?: string | null; active?: boolean | null }[] | undefined | null): string | null {
  const counts = new Map<string, number>();
  for (const m of moments ?? []) {
    const role = m.active ? (m.role ?? '').trim() : '';
    if (role) counts.set(role, (counts.get(role) ?? 0) + 1);
  }
  let best: string | null = null, n = 0;
  for (const [role, count] of counts) if (count > n) { best = role; n = count; }
  return best;
}

/**
 * The estim_import_prices payload: new items only, the name exactly as write-reply saved it (the link to the job item
 * is an exact name match), source as a one-item list like the price import stores, and no role key when unknown so the
 * database default applies. The hourly rate and files are not touched.
 */
export function priceGapPayload(rows: readonly PriceGapRow[], threadId: string, date: string, role: string | null) {
  const source: PriceGapSource[] = [{ kind: 'utkast', thread_id: threadId, date }];
  return {
    moments: rows.map(r => ({
      name: r.name.trim(), unit: r.unit.trim() || 'st',
      hours_per_unit: amount(r.hours), material_per_unit_ex_vat: moneyAmount(r.material),
      rot_eligible: r.rot, ...(role ? { role } : {}), source,
    })),
    hourly_rate: null,
    files: [] as string[],
  };
}

/** A switched-off price-list item with the same name as a missing job item. `others` counts further inactive ones. */
export interface PriceGapOff { id: string; name: string; unit: string; role: string; hours: number; material: number; rot: boolean; others: number }
type CatalogItem = { id?: string | null; name?: string | null; unit?: string | null; role?: string | null; active?: boolean | null;
  hours_per_unit?: number | string | null; material_per_unit_ex_vat?: number | string | null; rot_eligible?: boolean | null;
  updated_at?: string | null; created_at?: string | null };

/**
 * The inactive item the box offers to switch on for a name: the most recently changed one with that name (trimmed,
 * lower case, whitespace collapsed). None when an active item carries the name: that case is the rerun's to link.
 */
export function inactiveMatch(name: string, moments: readonly CatalogItem[] | undefined | null): PriceGapOff | null {
  const same = (moments ?? []).filter(m => typeof m.name === 'string' && key(m.name) === key(name) && typeof m.id === 'string' && m.id);
  if (!same.length || same.some(m => m.active)) return null;
  const when = (m: CatalogItem) => m.updated_at ?? m.created_at ?? '';
  const latest = same.reduce((a, b) => (when(b) > when(a) ? b : a));
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
  return {
    id: latest.id as string, name: (latest.name as string).trim(), unit: (latest.unit ?? '').trim() || 'st', role: (latest.role ?? '').trim(),
    hours: num(latest.hours_per_unit), material: num(latest.material_per_unit_ex_vat), rot: latest.rot_eligible !== false, others: same.length - 1,
  };
}

/** A stored number as the box shows it in a field: Swedish decimal comma, empty for 0. */
export function fieldValue(n: number): string {
  return n > 0 ? String(n).replace('.', ',') : '';
}

/**
 * One save that gives the switched-off item the typed values and switches it on (a single update, so it either
 * happens completely or not at all). Name, unit and role stay as the item has them.
 */
export function reactivateMoment(row: PriceGapRow, off: PriceGapOff, fallbackRole: string | null) {
  return {
    id: off.id, name: off.name, unit: off.unit, hours_per_unit: amount(row.hours), material_per_unit_ex_vat: moneyAmount(row.material),
    role: off.role || fallbackRole || 'elektriker', rot_eligible: row.rot, active: true,
  };
}
