import { createFileRoute } from '@tanstack/react-router';

/** Scheduler endpoint for inbox notifications (docs/inbox/inbox-notify.sql); adding it activates no schedule. */
export const Route = createFileRoute('/api/public/inbox-notify-worker')({
  server: { handlers: { POST: async ({ request }) => {
    const { channelAutoReplyWorkerAuthorized: workerAuthorized } = await import('@/lib/channel-autoreply-auth');
    if (!workerAuthorized(process.env['INBOX_NOTIFY_WORKER_SECRET'], request.headers.get('x-estim-inbox-notify-secret'))) {
      return Response.json({ error: 'Åtkomst nekad.' }, { status: 401 });
    }
    // The scheduler supplies no company or recipient data. Do not decode request bodies.
    const { inboxNotifyEnabled } = await import('@/lib/inbox-notify-flag.server');
    if (!inboxNotifyEnabled()) return Response.json({ enabled: false });
    try {
      const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
      const { runInboxNotify } = await import('@/lib/inbox-notify-worker.server');
      const result = await runInboxNotify({ db: supabaseAdmin as never });
      return Response.json(result, { status: result.ready ? 200 : 503 });
    } catch {
      console.error('[inbox-notify-worker]', { code: 'worker-failed' });
      return Response.json({ error: 'Notiser kunde inte behandlas.' }, { status: 503 });
    }
  } } },
});
