// Test companies and the admin page "Tester" (main switch TEST_COMPANY, off by default). Every function refuses
// before any read while the switch is off, checks the platform role on the caller's own client (RLS) before the
// service-role client is loaded, and writes only the new objects of docs/access/test-companies.sql.
import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';
import { assertBoundedInput } from './input-limits';
import {
  ALREADY_IN_COMPANY_MESSAGE, MOMENTS_FAILED_MESSAGE, OWN_COMPANY_ONLY_MESSAGE, TEST_COMPANY_OFF_MESSAGE, TEST_SQL_MISSING_MESSAGE,
  featureTestRows, parseFeatureTick, parseTestCompanyName, parseTestMark, testCompanySqlMessage, type FeatureEvent, type FeatureTestRow, type FeatureTick,
} from './test-company-rules';

type Context = { supabase: Parameters<typeof import('./access.server').requireManager>[0]; userId: string };

async function platformAdmin(context: Context) {
  const { testCompaniesEnabled } = await import('./test-company.server');
  if (!testCompaniesEnabled()) throw new Error(TEST_COMPANY_OFF_MESSAGE);
  const { requireManager } = await import('./access.server');
  const access = await requireManager(context.supabase, context.userId);
  if (!access.platform) throw new Error('Du saknar behörighet.');
  return access;
}

async function serviceClient() {
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  // The tables and functions are new; the generated types learn them once Lovable has applied the SQL.
  return supabaseAdmin as unknown as import('@supabase/supabase-js').SupabaseClient;
}

/** A platform admin without a company creates a test company and becomes its owner at once; no invitation is sent. */
export const createTestCompany = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { name: string }) => { assertBoundedInput(input); return parseTestCompanyName(input); })
  .handler(async ({ context, data }): Promise<{ companyId: string; notice?: string }> => {
    const access = await platformAdmin(context);
    if (access.membership) throw new Error(ALREADY_IN_COMPANY_MESSAGE);
    const db = await serviceClient();
    // Company, mark and membership in one transaction, so a failure never leaves the admin owner of an ordinary company.
    const created = await db.rpc('estim_create_test_company', { actor: context.userId, company_name: data.name });
    if (created.error || typeof created.data !== 'string') throw new Error(testCompanySqlMessage(created.error) ?? 'Testföretaget kunde inte skapas.');
    const companyId = created.data;
    // The standard moments, as for every new company; the company works without them.
    const { electricianMoments } = await import('@/data/electrician-moments');
    const moments = await db.from('moments').insert(electricianMoments.map(moment => ({ ...moment, company_id: companyId })));
    return moments.error ? { companyId, notice: MOMENTS_FAILED_MESSAGE } : { companyId };
  });

/** Marks or unmarks the admin's own company. Nothing else changes: no data is moved, deleted or disconnected. */
export const setOwnTestCompany = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; test: boolean }) => { assertBoundedInput(input); return parseTestMark(input); })
  .handler(async ({ context, data }): Promise<{ test: boolean }> => {
    const access = await platformAdmin(context);
    if (access.membership?.company_id !== data.companyId) throw new Error(OWN_COMPANY_ONLY_MESSAGE);
    const db = await serviceClient();
    const changed = data.test
      ? await db.from('test_companies').upsert({ company_id: data.companyId, created_by: context.userId }, { onConflict: 'company_id', ignoreDuplicates: true })
      : await db.from('test_companies').delete().eq('company_id', data.companyId);
    if (changed.error) throw new Error(testCompanySqlMessage(changed.error) ?? 'Testmarkeringen kunde inte ändras.');
    const event = data.test ? 'Testföretag markerat' : 'Testmarkering borttagen';
    const logged = await db.from('audit_log').insert({ company_id: data.companyId, user_id: context.userId, event, after: { test: data.test } });
    if (logged.error) console.error('[test-company] audit failed', logged.error.code ?? 'unknown');
    return { test: data.test };
  });

export type FeatureTestsPanel = { enabled: false } | {
  enabled: true;
  rows: FeatureTestRow[];
  sqlMissing: boolean;
  /** The admin's own active test company; null without one (pilots can still be chosen). */
  company: { id: string; name: string } | null;
  /** Active ordinary companies that can be chosen as pilots (test companies are not pilots). */
  companies: { id: string; name: string }[];
  /** The latest changes, newest first; only platform admins ever see them. */
  events: FeatureEvent[];
};

const EVENT_LIMIT = 20;
type Row = Record<string, unknown>;

/**
 * The admin page "Tester": every listed flag with its state in the admin's own test company and the pilot companies
 * it is on for, the companies that can be added and the latest changes. Nothing is read while TEST_COMPANY is off.
 */
export const loadFeatureTests = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<FeatureTestsPanel> => {
    const { testCompaniesEnabled } = await import('./test-company.server');
    if (!testCompaniesEnabled()) return { enabled: false };
    const access = await platformAdmin(context);
    const db = await serviceClient();
    const [ticks, marks, companies, events] = await Promise.all([
      db.from('feature_tests').select('company_id,flag,enabled_at'),
      db.from('test_companies').select('company_id'),
      db.from('companies').select('id,name,active'),
      db.from('feature_test_events').select('company_id,flag,enabled,actor,created_at').order('created_at', { ascending: false }).limit(EVENT_LIMIT),
    ]);
    const sqlMissing = [ticks.error, marks.error, events.error].some(error => error && testCompanySqlMessage(error) === TEST_SQL_MISSING_MESSAGE);
    if (companies.error || (!sqlMissing && (ticks.error || marks.error || events.error))) throw new Error('Testerna kunde inte läsas.');
    const all = (companies.data ?? []) as { id: string; name: string; active: boolean }[];
    const names = new Map(all.map(c => [c.id, c.name]));
    const tests = new Set(sqlMissing ? [] : ((marks.data ?? []) as Row[]).map(r => String(r['company_id'])));
    const cid = access.membership?.company_id ?? null;
    const own = all.find(c => c.id === cid && c.active && tests.has(c.id));
    const company = own ? { id: own.id, name: own.name } : null;
    const tickRows = sqlMissing ? [] : (ticks.data ?? []) as FeatureTick[];
    const eventRows = sqlMissing ? [] : (events.data ?? []) as { company_id: string; flag: string; enabled: boolean; actor: string; created_at: string }[];
    // The names of whoever made the latest changes (platform admins), read once.
    const actorIds = [...new Set(eventRows.map(e => e.actor))];
    const people = actorIds.length ? await db.from('profiles').select('id,display_name').in('id', actorIds) : { data: [], error: null };
    const actors = new Map(((people.data ?? []) as { id: string; display_name: string }[]).map(p => [p.id, p.display_name]));
    const labels = new Map(Object.entries(FEATURE_FLAGS as Record<string, { label: string }>).map(([name, info]) => [name, info.label]));
    return {
      enabled: true,
      sqlMissing,
      company,
      rows: featureTestRows(FEATURE_FLAGS, process.env, tickRows, company?.id ?? null, names),
      companies: all.filter(c => c.active && !tests.has(c.id)).map(c => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name, 'sv')),
      events: eventRows.map(e => ({ at: e.created_at, flag: e.flag, label: labels.get(e.flag) ?? e.flag, company: names.get(e.company_id) ?? 'Raderat företag', enabled: e.enabled, actor: actors.get(e.actor) ?? '' })),
    };
  });

/** Turns one listed flag on or off for one company (the admin's own test company or a pilot); live and off stay in
 * the secrets. Nothing is written to the company's own audit log, so a pilot never sees it. */
export const setFeatureTest = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { name: string; on: boolean; companyId: string }) => { assertBoundedInput(input); return parseFeatureTick(input, FEATURE_FLAGS); })
  .handler(async ({ context, data }): Promise<{ name: string; on: boolean; companyId: string }> => {
    await platformAdmin(context);
    const db = await serviceClient();
    const saved = await db.rpc('estim_set_feature_test', { actor: context.userId, target: data.companyId, feature: data.name, enabled: data.on });
    if (saved.error) throw new Error(testCompanySqlMessage(saved.error) ?? 'Valet kunde inte sparas.');
    return data;
  });
