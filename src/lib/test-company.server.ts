// Server side of test companies and flags with a test mode (main switch TEST_COMPANY, off by default; rules in
// supabase/functions/_shared/feature-flag.ts, SQL in docs/access/test-companies.sql).
// The user's own client reads under RLS: feature_tests shows only the ticks of the caller's own active company, and a
// tick exists only in a test company (where that company's platform admin set it), so one read answers "is it on here".
// A missing table (SQL not applied) counts as not a test company.
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  FEATURE_FLAGS,
  featureForCompany as sharedFeatureForCompany,
  flagOn,
  secretState,
  testCompaniesOn,
  type FeatureFlag,
  type TableReader,
} from '../../supabase/functions/_shared/feature-flag';
import { FEATURE_OFF_MESSAGE } from './test-company-rules';

type Env = Record<string, string | undefined>;
// The tables are new; the generated types learn them once Lovable has applied the SQL.
type Raw = SupabaseClient;
const MISSING = new Set(['42P01', 'PGRST205']);

export const testCompaniesEnabled = (env: Env = process.env) => testCompaniesOn(env['TEST_COMPANY']);

/** What the browser needs: which listed flags are on for the caller, whether their company is a test company and
 * whether the main switch is on. Null (no key, no read) while TEST_COMPANY is off and no listed flag is live. */
export interface FeaturesView { on: string[]; testCompany: boolean; testCompanies: boolean }

export async function featuresView(db: unknown, hasCompany: boolean, env: Env = process.env, names: readonly string[] = Object.keys(FEATURE_FLAGS)): Promise<FeaturesView | null> {
  const main = testCompaniesEnabled(env);
  const states = names.map(name => [name, secretState(env[name])] as const);
  if (!main && !states.some(([, state]) => state === 'live')) return null;
  let testCompany = false;
  let ticks = new Set<string>();
  if (main && hasCompany) {
    const raw = db as Raw;
    const [mark, ticked] = await Promise.all([
      raw.from('test_companies').select('company_id').limit(1),
      states.some(([, state]) => state === 'page') ? raw.from('feature_tests').select('flag') : Promise.resolve({ data: [], error: null }),
    ]);
    // Fails closed: an unreadable mark or tick list leaves the test features off, and the workspace still loads.
    testCompany = !mark.error && (mark.data?.length ?? 0) > 0;
    if (mark.error && !MISSING.has(mark.error.code ?? '')) console.error('[test-company] mark read failed', mark.error.code ?? 'unknown');
    if (!ticked.error) ticks = new Set((ticked.data ?? []).map(row => (row as { flag: string }).flag));
  }
  const on = states.filter(([name, state]) => flagOn(state, { testCompaniesOn: main, ticked: ticks.has(name) })).map(([name]) => name);
  return { on, testCompany, testCompanies: main };
}

/**
 * First line of a server function that belongs to a listed implementation: `await requireFeature(context.supabase, 'X')`.
 * Off refuses before any read; live passes without a read; otherwise one RLS read of the tick, which a member sees only
 * while it is ticked in their own active test company.
 */
export async function requireFeature(db: unknown, name: FeatureFlag, env: Env = process.env): Promise<void> {
  if (!(await featureOnForCaller(db, name, env))) throw new Error(FEATURE_OFF_MESSAGE);
}

export async function featureOnForCaller(db: unknown, name: string, env: Env = process.env): Promise<boolean> {
  const secret = secretState(env[name]);
  if (secret !== 'page') return secret === 'live';
  if (!testCompaniesEnabled(env)) return false;
  const tick = await (db as Raw).from('feature_tests').select('flag').eq('flag', name).maybeSingle();
  if (tick.error && !MISSING.has(tick.error.code ?? '')) console.error('[test-company] tick read failed', tick.error.code ?? 'unknown');
  return !tick.error && Boolean(tick.data);
}

/** For jobs and workers with the service role: whether a listed flag is on for one company. */
export function featureForCompany(db: unknown, companyId: string, name: FeatureFlag, env: Env = process.env): Promise<boolean> {
  return sharedFeatureForCompany(key => env[key], db as TableReader, companyId, name);
}
