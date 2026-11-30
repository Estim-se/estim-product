import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import { parseRetentionSettings, notice, type RetentionSettings } from './retention-rules';

// Admin panel: the deletion settings (days, warning days, on/off switches). Platform admins only.
export type RetentionPanel =
  | { enabled: false }
  | { enabled: true; accounts: boolean; companies: boolean; settings: RetentionSettings; waiting: { accounts: number; companies: number } };

async function platformOnly(context: { supabase: Parameters<typeof import('./access.server').requireManager>[0]; userId: string }) {
  const { requireManager } = await import('./access.server');
  const access = await requireManager(context.supabase, context.userId);
  if (!access.platform) throw new Error('Du saknar behörighet.');
}

export const loadRetention = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).handler(async ({ context }): Promise<RetentionPanel> => {
  await platformOnly(context);
  const { accountRetentionEnabled, companyRetentionEnabled, readSettings } = await import('./retention.server');
  if (!accountRetentionEnabled() && !companyRetentionEnabled()) return { enabled: false };
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const raw = supabaseAdmin as unknown as import('./retention.server').Raw;
  const settings = await readSettings(raw).catch(() => { throw new Error('Kunde inte läsa inställningarna för radering.'); });
  // How many would get their first warning at once if a switch were turned on, as of the last daily run.
  const cutoff = (days: number, warn: number[]) => new Date(Date.now() - (days - notice(warn)) * 86_400_000).toISOString();
  const [accounts, companies] = await Promise.all([
    raw.from('account_retention').select('user_id', { count: 'exact', head: true }).lte('without_company_since', cutoff(settings.accountDays, settings.accountWarningDays)),
    raw.from('company_retention').select('company_id', { count: 'exact', head: true }).is('deleted_at', null).lte('deactivated_since', cutoff(settings.companyDays, settings.companyWarningDays)),
  ]);
  return { enabled: true, accounts: accountRetentionEnabled(), companies: companyRetentionEnabled(), settings, waiting: { accounts: accounts.count ?? 0, companies: companies.count ?? 0 } };
});

export const saveRetention = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator((input: unknown) => {
  assertBoundedInput(input);
  return parseRetentionSettings(input);
}).handler(async ({ context, data }) => {
  await platformOnly(context);
  const { accountRetentionEnabled, companyRetentionEnabled } = await import('./retention.server');
  if (!accountRetentionEnabled() && !companyRetentionEnabled()) throw new Error('Du saknar behörighet.');
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const raw = supabaseAdmin as unknown as import('./retention.server').Raw;
  const saved = await raw.from('retention_settings').update({
    account_days: data.accountDays, company_days: data.companyDays,
    account_warning_days: data.accountWarningDays, company_warning_days: data.companyWarningDays,
    account_deletion_enabled: data.accountDeletionEnabled, company_deletion_enabled: data.companyDeletionEnabled,
    updated_by: context.userId,
  }).eq('id', true).select('id').maybeSingle();
  if (saved.error || !saved.data) throw new Error('Inställningarna kunde inte sparas.');
  return { ok: true as const };
});
