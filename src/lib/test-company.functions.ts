// Test companies and the admin page "Tester" (main switch TEST_COMPANY, off by default). Every function refuses
// before any read while the switch is off, checks the platform role on the caller's own client (RLS) before the
// service-role client is loaded, and writes only the new objects of docs/access/test-companies.sql.
import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';
import { assertBoundedInput } from './input-limits';
import {
  ALREADY_IN_COMPANY_MESSAGE, MOMENTS_FAILED_MESSAGE, OWN_COMPANY_ONLY_MESSAGE, TEST_COMPANY_OFF_MESSAGE, TEST_SQL_MISSING_MESSAGE,
  featureTestRows, parseFeatureTick, parseTestCompanyName, parseTestMark, testCompanySqlMessage, type FeatureTestRow,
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

export type FeatureTestsPanel = { enabled: false }
  | { enabled: true; rows: FeatureTestRow[]; sqlMissing: boolean; company: { id: string; name: string } | null };

/**
 * The admin page "Tester": every listed flag with its state in the admin's own test company (the ticks belong to that
 * one company; company null when the admin has no active test company). Nothing is read while TEST_COMPANY is off.
 */
export const loadFeatureTests = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<FeatureTestsPanel> => {
    const { testCompaniesEnabled } = await import('./test-company.server');
    if (!testCompaniesEnabled()) return { enabled: false };
    const access = await platformAdmin(context);
    const cid = access.membership?.company_id ?? null;
    let company: { id: string; name: string } | null = null;
    let ticks: { flag: string; enabled_at: string }[] = [];
    let sqlMissing = false;
    if (cid) {
      const db = await serviceClient();
      const [mark, own, rows] = await Promise.all([
        db.from('test_companies').select('company_id').eq('company_id', cid).maybeSingle(),
        db.from('companies').select('name,active').eq('id', cid).maybeSingle(),
        db.from('feature_tests').select('flag,enabled_at').eq('company_id', cid),
      ]);
      sqlMissing = [mark.error, rows.error].some(error => error && testCompanySqlMessage(error) === TEST_SQL_MISSING_MESSAGE);
      if (!sqlMissing && (mark.error || own.error || rows.error)) throw new Error('Testerna kunde inte läsas.');
      const named = own.data as { name: string; active: boolean } | null;
      if (!sqlMissing && mark.data && named?.active) {
        company = { id: cid, name: named.name };
        ticks = (rows.data ?? []) as { flag: string; enabled_at: string }[];
      }
    }
    return { enabled: true, rows: featureTestRows(FEATURE_FLAGS, process.env, ticks), sqlMissing, company };
  });

/** Ticks or unticks one listed flag in the admin's own test company; live and off stay in the secrets. */
export const setFeatureTest = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { name: string; on: boolean }) => { assertBoundedInput(input); return parseFeatureTick(input, FEATURE_FLAGS); })
  .handler(async ({ context, data }): Promise<{ name: string; on: boolean }> => {
    await platformAdmin(context);
    const db = await serviceClient();
    const saved = await db.rpc('estim_set_feature_test', { actor: context.userId, feature: data.name, enabled: data.on });
    if (saved.error) throw new Error(testCompanySqlMessage(saved.error) ?? 'Bocken kunde inte sparas.');
    return data;
  });
