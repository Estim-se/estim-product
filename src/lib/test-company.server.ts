// Server side of test companies and flags with a test mode (main switch TEST_COMPANY, off by default; rules in
// supabase/functions/_shared/feature-flag.ts, SQL in docs/access/test-companies.sql).
// The user's own client reads under RLS: feature_tests shows only the ticks of the caller's own active company, and a
// tick exists only in a test company (where that company's platform admin set it), so one read answers "is it on here".
// A missing table (SQL not applied) counts as not a test company.
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  FEATURE_FLAGS,
  channelSecretStates,
  channelsOn,
  featureChannelsByCompany,
  featureForCompany as sharedFeatureForCompany,
  flagChannels,
  flagOn,
  secretState,
  testCompaniesOn,
  type ChannelFlag,
  type FeatureChannel,
  type FeatureFlag,
  type FeatureInfo,
  type TableReader,
} from '../../supabase/functions/_shared/feature-flag';
import { FEATURE_OFF_MESSAGE } from './test-company-rules';

type Env = Record<string, string | undefined>;
// The tables are new; the generated types learn them once Lovable has applied the SQL.
type Raw = SupabaseClient;
const MISSING = new Set(['42P01', 'PGRST205']);

export const testCompaniesEnabled = (env: Env = process.env) => testCompaniesOn(env['TEST_COMPANY']);

/** What the browser needs: which listed on/off flags are on for the caller, the channels each listed channel-list flag
 * is on for, whether their company is a test company and whether the main switch is on. Null (no key, no read) while
 * TEST_COMPANY is off and no listed flag or channel is live. */
export interface FeaturesView { on: string[]; channels: Record<string, FeatureChannel[]>; testCompany: boolean; testCompanies: boolean }

export async function featuresView(db: unknown, hasCompany: boolean, env: Env = process.env, listed: readonly string[] | Record<string, FeatureInfo> = FEATURE_FLAGS): Promise<FeaturesView | null> {
  const registry: Record<string, FeatureInfo> = Array.isArray(listed) ? Object.fromEntries(listed.map(name => [name, { label: name, added: '2026-01-01' }])) : listed as Record<string, FeatureInfo>;
  const main = testCompaniesEnabled(env);
  const entries = Object.entries(registry);
  const plain = entries.filter(([, info]) => !info.channels?.length).map(([name]) => [name, secretState(env[name])] as const);
  const lists = entries.filter(([, info]) => info.channels?.length).map(([name, info]) => [name, channelSecretStates(env[name], info.channels!)] as const);
  const all = [...plain.map(([, state]) => state), ...lists.flatMap(([, states]) => Object.values(states))];
  if (!main && !all.includes('live')) return null;
  let testCompany = false;
  let ticks = new Set<string>();
  if (main && hasCompany) {
    const raw = db as Raw;
    const [mark, ticked] = await Promise.all([
      raw.from('test_companies').select('company_id').limit(1),
      all.includes('page') ? raw.from('feature_tests').select('flag') : Promise.resolve({ data: [], error: null }),
    ]);
    // Fails closed: an unreadable mark or tick list leaves the test features off, and the workspace still loads.
    testCompany = !mark.error && (mark.data?.length ?? 0) > 0;
    if (mark.error && !MISSING.has(mark.error.code ?? '')) console.error('[test-company] mark read failed', mark.error.code ?? 'unknown');
    if (!ticked.error) ticks = new Set((ticked.data ?? []).map(row => (row as { flag: string }).flag));
  }
  const on = plain.filter(([name, state]) => flagOn(state, { testCompaniesOn: main, ticked: ticks.has(name) })).map(([name]) => name);
  const channels = Object.fromEntries(lists.map(([name, states]) => [name, channelsOn(name, states, { testCompaniesOn: main, ticked: tick => ticks.has(tick) })]));
  return { on, channels, testCompany, testCompanies: main };
}

/** The channels a listed channel-list flag is on for in the caller's company: from the view when there is one, else
 * the secret's live channels (no read). */
export function viewChannels(view: FeaturesView | null, name: ChannelFlag, env: Env = process.env): FeatureChannel[] {
  return view?.channels[name] ?? channelsOn(name, channelSecretStates(env[name], flagChannels(name)), { testCompaniesOn: false, ticked: () => false });
}

/** For workers with the service role: the channels a listed channel-list flag is on for, per company, in one read. */
export function featureChannelsPerCompany(db: unknown, companyIds: readonly string[], name: ChannelFlag, env: Env = process.env): Promise<Map<string, FeatureChannel[]>> {
  return featureChannelsByCompany(key => env[key], db, companyIds, name);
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
