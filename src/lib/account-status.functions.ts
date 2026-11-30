import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { noCompanyPageEnabled, type AccountStatus } from './no-company';

// Why a signed-in person sees no company (flag VITE_NO_COMPANY_PAGE): removed, or in a deactivated company. Reads only
// the caller's own membership and that company's name and state; never another person's or company's data.
export const accountStatus = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).handler(async ({ context }): Promise<AccountStatus> => {
  if (!noCompanyPageEnabled()) return { state: 'disabled' };
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const [member, platform] = await Promise.all([
    db.from('company_members').select('company_id').eq('user_id', context.userId).maybeSingle(),
    db.from('platform_admins').select('user_id').eq('user_id', context.userId).maybeSingle(),
  ]);
  if (member.error || platform.error) throw new Error('Kunde inte läsa kontot.');
  if (platform.data) return { state: 'platform' };
  if (!member.data) {
    // ACCOUNT_RETENTION with the admin switch on: when the account will be deleted, read from its own countdown only.
    const { accountRetentionEnabled, readSettings } = await import('./retention.server');
    if (!accountRetentionEnabled()) return { state: 'none' };
    try {
      const raw = db as unknown as import('./retention.server').Raw;
      const settings = await readSettings(raw);
      if (!settings.accountDeletionEnabled) return { state: 'none' };
      const row = await raw.from('account_retention').select('without_company_since,first_warned_at').eq('user_id', context.userId).maybeSingle();
      const r = row.data as { without_company_since: string; first_warned_at: string | null } | null;
      const { deletionDate } = await import('./retention-rules');
      const date = r ? deletionDate({ since: r.without_company_since, deleteAfterDays: settings.accountDays, warningDays: settings.accountWarningDays, firstWarnedAt: r.first_warned_at, now: Date.now() }).toISOString() : null;
      return { state: 'none', deletion: { date, days: settings.accountDays } };
    } catch {
      return { state: 'none' };
    }
  }
  const company = await db.from('companies').select('name,active').eq('id', member.data.company_id).maybeSingle();
  if (company.error) throw new Error('Kunde inte läsa kontot.');
  return company.data && !company.data.active ? { state: 'inactive', companyName: company.data.name ?? null } : { state: 'member' };
});
