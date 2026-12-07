import { createFileRoute } from '@tanstack/react-router';

// Daily deletion after the retention period, mailbox disconnect retries and the cleanup of manual reply attachments
// (pg_cron → pg_net, header x-estim-secret).
// The secret is checked against Supabase Vault in the database (estim_account_retention_secret_valid); the response
// holds counts only. With every flag off it does nothing.
export const Route = createFileRoute('/api/public/account-retention')({
  server: { handlers: { POST: async ({ request }) => {
    const { accountRetentionEnabled, companyRetentionEnabled, deactivationDisconnectsEmail, runRetention } = await import('@/lib/retention.server');
    const { manualAttachmentsEnabled } = await import('@/lib/draft-attachments-cleanup.server');
    if (!accountRetentionEnabled() && !companyRetentionEnabled() && !deactivationDisconnectsEmail() && !manualAttachmentsEnabled()) return Response.json({ ok: true, disabled: true });
    const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
    const supplied = request.headers.get('x-estim-secret');
    if (!supplied || supplied.length > 500) return Response.json({ error: 'Åtkomst nekad.' }, { status: 401 });
    const valid = await (db as unknown as { rpc: (fn: string, args: object) => Promise<{ data: unknown; error: unknown }> }).rpc('estim_account_retention_secret_valid', { p_secret: supplied });
    if (valid.error || valid.data !== true) return Response.json({ error: 'Åtkomst nekad.' }, { status: 401 });
    return Response.json({ ok: true, ...await runRetention(db) });
  } } },
});
