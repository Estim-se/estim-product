// IP-H (IR 1): "Gör ni detta?" and the price in one form, where JOB_BANK and PRICE_GAP_BOX both cover the channel.
// Per asked item Ja / Inte just nu / Nej; Ja opens the item's price fields. Items the job bank already says yes to but
// that have no price are priced in the same form, so no second round is needed. The rows come from the names
// write-reply saved and from the interpretation (read in the browser); no write-reply change. Pure; no network.
import { missingPriceItems } from '../../supabase/functions/_shared/price-gap';
import { jobAnswers, type JobBankAnswer, type JobChoice } from './job-bank';
import { priceGapReady, priceGapRows, type PriceGapRow } from './price-gap';

export interface JobPriceRow extends PriceGapRow {
  /** The item as write-reply named it (the price is saved under this exact name: the link is an exact name match). */
  item: string;
  /** The name the job bank answer is saved under ("Sparas som"). */
  bankName: string;
  /** null until answered; always 'ja' for an item the bank already said yes to (`priceOnly`). */
  choice: JobChoice | null;
  /** The bank already does this work; only the price is missing. */
  priceOnly: boolean;
  /** A switched-off price-list item matches: true adds a new item instead of switching it on. */
  asNew: boolean;
}

const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The form's rows: one per asked item (in order), then one per item of the interpretation that has no price and was
 * not asked about (the bank's yes). Units come from the interpretation; "st" until it is read.
 */
export function jobPriceRows(asked: readonly string[], interpretation: unknown): JobPriceRow[] {
  const askedKeys = new Set(asked.map(key));
  const extra = [...new Set(missingPriceItems(interpretation).map(i => i.name).filter(n => n && !askedKeys.has(key(n))))];
  const units = priceGapRows([...asked, ...extra], interpretation);
  return units.map((r, i) => {
    const priceOnly = i >= asked.length;
    return { ...r, item: r.name, bankName: r.name, choice: priceOnly ? 'ja' : null, priceOnly, asNew: false };
  });
}

/** The rows that get a price: every "Ja". */
export const pricedRows = (rows: readonly JobPriceRow[]) => rows.filter(r => r.choice === 'ja');

/** Ready when every asked item is answered with a name to save, and every "Ja" has hours or material. */
export function jobPriceReady(rows: readonly JobPriceRow[]): boolean {
  if (!rows.length || rows.some(r => r.choice === null || !r.bankName.trim())) return false;
  const priced = pricedRows(rows);
  return priced.every(r => priceGapReady([r]));
}

/** What one submit saves: the bank answers (asked items only), the items declined here and the rows to price. */
export function jobPriceSubmit(rows: readonly JobPriceRow[]): { bank: JobBankAnswer[]; declined: string[]; priced: JobPriceRow[] } {
  const asked = rows.filter(r => !r.priceOnly);
  const { bank, declined } = jobAnswers(asked.map(r => ({ item: r.item, name: r.bankName, choice: r.choice ?? 'inte_nu' })));
  return { bank, declined, priced: pricedRows(rows) };
}

export const JOB_PRICE_TEXT = {
  heading: 'Gör ni det här jobbet, och vad kostar det?',
  intro: 'Kunden frågar om arbete som saknas i er prislista. Svara per arbete. Ja: ange pris, så sparas det i prislistan. Svaret sparas också i er jobbank.',
  priceOnly: 'Ni gör detta men priset saknas.',
  submit: 'Spara och fortsätt', working: 'Sparar och skriver svar…', workingNoAi: 'Sparar…',
  needsPrice: 'Ange timmar eller material för varje arbete ni gör.',
  failed: 'Kunde inte spara. Kontrollera värdena och försök igen.',
  partly: 'Allt sparades inte. Tryck på Spara igen, inget läggs till dubbelt.',
  declineAll: 'Ni har svarat nej till hela förfrågan.',
} as const;
