// Server-side health reads for the platform admin Dashboard. Callers must verify the platform admin
// role on the user's own RLS client before passing the service-role client here.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AdminDashboardHealth, AdminDashboardOnboardingRow, AdminExpiredEmail, AdminFailedWhatsApp, AdminRetentionSummary } from './admin-dashboard';
import { EMPTY_DASHBOARD_HEALTH } from './admin-dashboard';
import type { OnboardingStatus } from './onboarding';
import { onboardingEnabled } from './onboarding.server';
import { notice } from './retention-rules';
import { accountRetentionEnabled, companyRetentionEnabled, readSettings, type Raw } from './retention.server';
import type { WhatsAppFailureReason, WhatsAppRequestStatus } from './whatsapp-onboarding';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;
type Env = Record<string, string | undefined>;

async function readExpiredEmails(admin: Db): Promise<AdminExpiredEmail[]> {
  const res = await admin.from('email_connections').select('company_id,email,provider').eq('status', 'expired').limit(200);
  if (res.error || !res.data) return [];
  return (res.data as Array<{ company_id: string; email: string; provider: string }>).map(row => ({
    companyId: row.company_id,
    email: row.email,
    provider: row.provider,
  }));
}

async function readFailedWhatsApp(admin: Db, env: Env): Promise<AdminFailedWhatsApp[]> {
  if (env['WHATSAPP_ONBOARDING'] !== '1') return [];
  // Read only failed rows first; when none exist, skip scanning channels and other requests entirely.
  const failedRows = await admin
    .from('whatsapp_requests')
    .select('id,company_id,phone_e164,display_name,failure_reason,created_at')
    .eq('status', 'failed')
    .order('created_at', { ascending: false })
    .limit(100);
  if (failedRows.error || !failedRows.data?.length) return [];
  const failedCompanyIds = [...new Set((failedRows.data as Array<{ company_id: string }>).map(r => r.company_id))];
  const [channels, latestRows] = await Promise.all([
    admin.from('channels').select('company_id,phone_number_id').eq('type', 'wa').in('company_id', failedCompanyIds),
    admin
      .from('whatsapp_requests')
      .select('id,company_id,phone_e164,display_name,status,failure_reason,created_at')
      .in('company_id', failedCompanyIds)
      .order('created_at', { ascending: false }),
  ]);
  if (channels.error || latestRows.error) return [];
  const connected = new Set(
    ((channels.data ?? []) as Array<{ company_id: string; phone_number_id: string | null }>)
      .filter(c => Boolean(c.phone_number_id))
      .map(c => c.company_id),
  );
  const latestByCompany = new Map<
    string,
    { id: string; company_id: string; phone_e164: string; display_name: string; status: WhatsAppRequestStatus; failure_reason: WhatsAppFailureReason | null; created_at: string }
  >();
  for (const row of (latestRows.data ?? []) as Array<{
    id: string;
    company_id: string;
    phone_e164: string;
    display_name: string;
    status: WhatsAppRequestStatus;
    failure_reason: WhatsAppFailureReason | null;
    created_at: string;
  }>) {
    if (!latestByCompany.has(row.company_id)) latestByCompany.set(row.company_id, row);
  }
  const failed: AdminFailedWhatsApp[] = [];
  for (const row of latestByCompany.values()) {
    if (row.status === 'failed' && !connected.has(row.company_id)) {
      failed.push({
        id: row.id,
        companyId: row.company_id,
        phone: row.phone_e164,
        displayName: row.display_name,
        failureReason: row.failure_reason,
        createdAt: row.created_at,
      });
    }
  }
  return failed;
}

async function readOngoingOnboardings(admin: Db, env: Env): Promise<AdminDashboardOnboardingRow[]> {
  if (!onboardingEnabled(env)) return [];
  const rows = await admin.from('company_onboarding').select('company_id,status').neq('status', 'applied').limit(200);
  if (rows.error || !rows.data?.length) return [];
  const openRows = rows.data as Array<{ company_id: string; status: OnboardingStatus }>;
  const openIds = openRows.map(r => r.company_id);
  const meta = await admin
    .from('company_onboarding_admin')
    .select('company_id,contact_name,contact_phone,preferred_method,follow_up_at')
    .in('company_id', openIds);
  const metaMap = new Map(
    ((meta.data ?? []) as Array<{
      company_id: string;
      contact_name: string | null;
      contact_phone: string | null;
      preferred_method: 'self' | 'phone' | 'admin_does_all' | null;
      follow_up_at: string | null;
    }>).map(m => [m.company_id, m]),
  );
  return openRows.map(r => {
    const m = metaMap.get(r.company_id);
    return {
      companyId: r.company_id,
      status: r.status,
      contactName: m?.contact_name ?? null,
      contactPhone: m?.contact_phone ?? null,
      preferredMethod: m?.preferred_method ?? null,
      followUpAt: m?.follow_up_at ?? null,
    };
  });
}

async function readRetentionSummary(admin: Db, env: Env): Promise<AdminRetentionSummary> {
  const accountsOn = accountRetentionEnabled(env);
  const companiesOn = companyRetentionEnabled(env);
  if (!accountsOn && !companiesOn) return EMPTY_DASHBOARD_HEALTH.retention;
  try {
    const raw = admin as unknown as Raw;
    const settings = await readSettings(raw);
    const cutoff = (days: number, warn: number[]) => new Date(Date.now() - (days - notice(warn)) * 86_400_000).toISOString();
    const [accounts, companies] = await Promise.all([
      raw.from('account_retention').select('user_id', { count: 'exact', head: true }).lte('without_company_since', cutoff(settings.accountDays, settings.accountWarningDays)),
      raw.from('company_retention').select('company_id', { count: 'exact', head: true }).is('deleted_at', null).lte('deactivated_since', cutoff(settings.companyDays, settings.companyWarningDays)),
    ]);
    return {
      enabled: true,
      accounts: accountsOn,
      companies: companiesOn,
      accountDeletionEnabled: settings.accountDeletionEnabled,
      companyDeletionEnabled: settings.companyDeletionEnabled,
      waiting: { accounts: accounts.count ?? 0, companies: companies.count ?? 0 },
    };
  } catch {
    return EMPTY_DASHBOARD_HEALTH.retention;
  }
}

export async function readAdminDashboardHealth(admin: Db, env: Env = process.env): Promise<AdminDashboardHealth> {
  const [expiredEmails, failedWhatsApp, onboardings, retention] = await Promise.all([
    readExpiredEmails(admin),
    readFailedWhatsApp(admin, env),
    readOngoingOnboardings(admin, env),
    readRetentionSummary(admin, env),
  ]);
  return { expiredEmails, failedWhatsApp, onboardings, retention };
}
