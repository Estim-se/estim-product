import { createFileRoute } from '@tanstack/react-router';

/** Daily scheduler endpoint for mailbox-lost reminders (docs/inbox/connection-reminders.sql); adding it activates no schedule. */
export const Route = createFileRoute('/api/public/connection-reminders-worker')({
  server: { handlers: { POST: async ({ request }) => {
    const { channelAutoReplyWorkerAuthorized: workerAuthorized } = await import('@/lib/channel-autoreply-auth');
    if (!workerAuthorized(process.env['CONNECTION_REMINDERS_WORKER_SECRET'], request.headers.get('x-estim-connection-reminders-secret'))) {
      return Response.json({ error: 'Åtkomst nekad.' }, { status: 401 });
    }
    // The scheduler supplies no company or recipient data. Do not decode request bodies.
    const { connectionRemindersEnabled } = await import('@/lib/connection-reminders');
    if (!connectionRemindersEnabled()) return Response.json({ enabled: false });
    try {
      const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
      const { runConnectionReminders } = await import('@/lib/connection-reminders-worker.server');
      const result = await runConnectionReminders({ db: supabaseAdmin as never });
      return Response.json(result, { status: result.ready ? 200 : 503 });
    } catch {
      console.error('[connection-reminders-worker]', { code: 'worker-failed' });
      return Response.json({ error: 'Påminnelser kunde inte behandlas.' }, { status: 503 });
    }
  } } },
});
