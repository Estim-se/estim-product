// Feature flags with a test mode (main switch TEST_COMPANY, off by default). Zero dependencies, so the app server,
// the browser and the Edge Functions run the same rules (the same pattern as channel-autoreply-flag.ts).
//
// A new implementation that wants a test mode is listed in FEATURE_FLAGS below and checks its name with
// requireFeature / featureVisible / featureForCompany (see AGENTS.md). Its secret then decides:
//
//   "live" (also "1", "true", "on")  -> on for every company. Set in Lovable → Secrets; the admin page never does it.
//   "off"  (also "0", "false")       -> off for every company, whatever the admin page says (an emergency stop).
//   "test", or not set / ""          -> the admin page "Tester" decides: on in a test company where its platform
//                                       admin ticked it, off everywhere else (other test companies included).
//                                       Off for everyone while TEST_COMPANY is off.
//   anything else                    -> off, so a typo never turns something on.
//
// An implementation that does not want a test mode keeps today's plain on/off secret and is not listed here.

/** One implementation the admin page lists. `added` is the day it was listed (YYYY-MM-DD) and sorts the page;
 * `group` puts several flags of one implementation under one heading. */
export interface FeatureInfo {
  label: string;
  added: string;
  group?: string;
}

// Add new implementations here, e.g.
//   SAMTAL_UPPDRAG: { label: 'Uppdrag från samtal', group: 'Samtal', added: '2026-12-13' },
// The name is also the secret's name, so it must be upper case letters, digits and underscores.
export const FEATURE_FLAGS = {} as const satisfies Record<string, FeatureInfo>;

export type FeatureFlag = keyof typeof FEATURE_FLAGS & string;
export type SecretState = 'live' | 'off' | 'page';

export const FEATURE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
// Names the module itself uses; never a listed implementation.
const RESERVED = new Set(['TEST_COMPANY']);

export function secretState(value: string | undefined | null): SecretState {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'test') return 'page';
  if (raw === 'live' || raw === '1' || raw === 'true' || raw === 'on') return 'live';
  return 'off';
}

/** The main switch: test companies, the admin page and every tick work only while TEST_COMPANY is on. */
export function testCompaniesOn(value: string | undefined | null): boolean {
  return secretState(value) === 'live';
}

/** The one rule: live is on for all, off for none, and otherwise on only where the flag is ticked. A tick exists
 * only in a test company (it refers to the company's mark), so `ticked` means "ticked in this test company". */
export function flagOn(secret: SecretState, place: { testCompaniesOn: boolean; ticked: boolean }): boolean {
  if (secret !== 'page') return secret === 'live';
  return place.testCompaniesOn && place.ticked;
}

/** Problems with a registry entry (empty when it is fine); a test checks every listed flag. */
export function featureInfoProblems(name: string, info: FeatureInfo): string[] {
  const problems: string[] = [];
  if (!FEATURE_NAME.test(name) || RESERVED.has(name)) problems.push(`${name}: the name must be A-Z, 0-9 and _ and not TEST_COMPANY`);
  if (!info.label.trim()) problems.push(`${name}: label is empty`);
  if (info.group !== undefined && !info.group.trim()) problems.push(`${name}: group is empty`);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(info.added) ? new Date(`${info.added}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== info.added) problems.push(`${name}: added must be a real date YYYY-MM-DD`);
  return problems;
}

type Result = { data: unknown; error: { code?: string } | null };
interface Query extends PromiseLike<Result> { eq(column: string, value: string): Query; maybeSingle(): PromiseLike<Result> }
/** The part of a Supabase client the check needs (service role in Edge Functions and jobs). */
export interface TableReader { from(table: string): { select(columns: string): Query } }
export type EnvRead = (name: string) => string | undefined;

/**
 * Whether a flag is on for one company, for code that runs with the service role (Edge Functions, jobs, workers):
 * `featureForCompany(name => Deno.env.get(name), db, companyId, 'X')`. Live and off answer without a read, and so does
 * everything while TEST_COMPANY is off; otherwise one read of this company's tick. A failed read or missing SQL
 * counts as off.
 */
export async function featureForCompany(env: EnvRead, db: TableReader, companyId: string, name: string): Promise<boolean> {
  const secret = secretState(env(name));
  if (secret !== 'page') return secret === 'live';
  if (!testCompaniesOn(env('TEST_COMPANY')) || !FEATURE_NAME.test(name)) return false;
  try {
    const tick = await db.from('feature_tests').select('flag').eq('company_id', companyId).eq('flag', name).maybeSingle();
    return !tick.error && flagOn(secret, { testCompaniesOn: true, ticked: Boolean(tick.data) });
  } catch {
    return false;
  }
}
