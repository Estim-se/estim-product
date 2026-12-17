// Job bank (flag JOB_BANK, parts email and whatsapp; docs/feature-flags.md, SQL docs/channels/job-bank.sql). Per company
// a list of work it does and does not do (company_job_bank), filled by the craftsman's own answers. Work in the price
// list is always work the company does and never needs the bank.
//
// For a job item without a price-list link (the user's decision 2026-12-16):
//   - the bank says yes   -> today's flow (questions, then the price box);
//   - the bank says no    -> the work is declined in the reply, the way a person declines it in the price box
//                            (_shared/price-decline.ts), without asking again; the draft still needs approval;
//   - the bank is silent  -> the craftsman is asked "Gör ni detta?" before the customer gets any detail question:
//       "Ja"            saves a yes in the bank, never asked again;
//       "Inte just nu"  saves a no that lasts NOT_NOW_DAYS (ask_again_at) and declines the work here; until then the
//                       same kind of work is declined without asking, in this conversation and in every other one,
//                       also when the request words it differently; after that the craftsman is asked again;
//       "Nej, aldrig"   saves a no in the bank and declines the work here.
//     A no can be changed to a yes under Inställningar.
// Pure and without imports, so the app's tests run it too. Matching is done in code, never by the model.

/** askAgainAt: set on a "not now" no; from that time the entry no longer counts and the craftsman is asked again. */
export interface JobBankEntry { name: string; does: boolean; askAgainAt?: string | null | undefined }
/** How long "Inte just nu" keeps the question away. */
export const NOT_NOW_DAYS = 30;

/** False for a "not now" whose time has passed (or cannot be read as a time: then it is asked again). */
export function entryCounts(e: JobBankEntry, now: Date): boolean {
  if (e.does || !e.askAgainAt) return true;
  const until = Date.parse(e.askAgainAt);
  return Number.isFinite(until) && until > now.getTime();
}
export type JobVerdict = 'gor' | 'gor_inte' | 'okant';

/** The warning write-reply saves on the empty draft, one per item, like "Pris saknas: X". */
export const JOB_ASK_PREFIX = 'Gör ni detta: ';
export const JOB_ASK_FIELD = 'job_bank_ask';
export const JOB_NO_FIELD = 'job_bank_no';
const MAX_ASK = 8;

const STOP = new Set(['av', 'och', 'i', 'på', 'med', 'för', 'till', 'en', 'ett', 'st', 'ny', 'nya', 'nytt', 'samt', 'inkl', 'inklusive']);

/** The words that carry meaning: lower case, numbers kept ("22 kW" is not "11 kW"), filler words dropped. */
export function jobWords(name: string): string[] {
  return name.normalize('NFC').toLocaleLowerCase('sv').split(/[^0-9a-zåäöéü]+/u).filter(w => w && !STOP.has(w));
}

/** Two words are the same when equal, or when one continues the other ("laddbox" / "laddboxar"); numbers must be equal. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b)) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.startsWith(short) && long.length - short.length <= 3;
}

/** An entry covers an item when every meaningful word of the entry is in the item's name. */
export function entryCovers(entry: string, item: string): boolean {
  const need = jobWords(entry);
  const have = jobWords(item);
  return need.length > 0 && need.every(n => have.some(h => sameWord(n, h)));
}

/** The bank's word on one item: the most specific covering entry decides (a no for "Laddbox 22 kW" beats a yes for "Laddbox"); a tie is a no. */
export function bankVerdict(item: string, entries: readonly JobBankEntry[], now: Date = new Date()): JobVerdict {
  let best: { words: number; does: boolean } | null = null;
  for (const e of entries) {
    if (!entryCounts(e, now) || !entryCovers(e.name, item)) continue;
    const words = jobWords(e.name).length;
    if (!best || words > best.words || (words === best.words && !e.does)) best = { words, does: e.does };
  }
  return !best ? 'okant' : best.does ? 'gor' : 'gor_inte';
}

/** The unpriced items split by the bank: what to ask the craftsman about (unknown) and what the company never does. */
export function splitByBank(items: readonly string[], entries: readonly JobBankEntry[], now: Date = new Date()): { ask: string[]; no: string[] } {
  const ask: string[] = [];
  const no: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const name = raw.trim();
    const k = name.toLocaleLowerCase('sv');
    if (!name || seen.has(k)) continue;
    seen.add(k);
    const verdict = bankVerdict(name, entries, now);
    if (verdict === 'gor_inte') no.push(name);
    else if (verdict === 'okant' && ask.length < MAX_ASK) ask.push(name);
  }
  return { ask, no };
}

const names = (value: unknown): string[] => Array.isArray(value) ? value.filter((n): n is string => typeof n === 'string' && n.trim() !== '').slice(0, 20) : [];

/** What interpret-request kept in the interpretation. */
export function jobBankState(interpretation: unknown): { ask: string[]; no: string[] } {
  const i = (interpretation ?? {}) as Record<string, unknown>;
  return { ask: names(i[JOB_ASK_FIELD]), no: names(i[JOB_NO_FIELD]) };
}

export function jobAskWarnings(items: readonly string[]): string[] {
  return items.map(name => JOB_ASK_PREFIX + name);
}

/** The asked names in a draft's saved warnings. */
export function jobAskNames(warnings: readonly unknown[] | undefined | null): string[] {
  const out: string[] = [];
  for (const w of warnings ?? []) {
    if (typeof w !== 'string' || !w.startsWith(JOB_ASK_PREFIX)) continue;
    const name = w.slice(JOB_ASK_PREFIX.length).trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

export function withoutJobAsk(warnings: readonly string[] | undefined | null): string[] {
  return (warnings ?? []).filter(w => !w.startsWith(JOB_ASK_PREFIX));
}

/** The fact shown with the conversation when the bank declined work. */
export function jobBankFact(no: readonly string[]): string | null {
  return no.length ? `Enligt jobbanken gör ni inte: ${no.join(', ')}` : null;
}

type Reader = { from: (table: string) => { select: (columns: string) => { eq: (column: string, value: string) => PromiseLike<{ data: unknown; error: { code?: string } | null }> } } };

/**
 * The company's bank, read by the Edge functions. Null when it cannot be read (the table is not applied yet, or the
 * read failed): the caller then asks nothing and declines nothing, which is today's flow.
 */
export async function readJobBank(db: unknown, companyId: string): Promise<JobBankEntry[] | null> {
  try {
    const res = await (db as Reader).from('company_job_bank').select('name,does,ask_again_at').eq('company_id', companyId);
    if (res.error || !Array.isArray(res.data)) return null;
    return (res.data as Record<string, unknown>[]).flatMap(r => typeof r['name'] === 'string' && typeof r['does'] === 'boolean' ? [{ name: r['name'], does: r['does'], askAgainAt: typeof r['ask_again_at'] === 'string' ? r['ask_again_at'] : null }] : []);
  } catch {
    return null;
  }
}
