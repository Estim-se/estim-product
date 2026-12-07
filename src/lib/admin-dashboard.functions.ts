// Platform-admin Dashboard health read (expired mailboxes, failed WhatsApp, onboarding follow-ups, retention).
// Authorizes against the user's RLS role rows before loading the service-role client.
import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import type { AdminDashboardHealth } from './admin-dashboard';

export const loadAdminDashboard = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminDashboardHealth> => {
    const { requireManager } = await import('./access.server');
    const access = await requireManager(context.supabase, context.userId);
    if (!access.platform) throw new Error('Du saknar behörighet.');
    const [{ supabaseAdmin }, { readAdminDashboardHealth }] = await Promise.all([
      import('@/integrations/supabase/client.server'),
      import('./admin-dashboard.server'),
    ]);
    return readAdminDashboardHealth(supabaseAdmin);
  });
