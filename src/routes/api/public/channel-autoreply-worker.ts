import { createFileRoute } from '@tanstack/react-router';

/** Dedicated scheduler endpoint; adding its code does not create or activate a schedule. */
export const Route = createFileRoute('/api/public/channel-autoreply-worker')({
  server: { handlers: { POST: async ({ request }) => {
    const { channelAutoReplyWorkerAuthorized } = await import('@/lib/channel-autoreply-auth');
    if (!channelAutoReplyWorkerAuthorized(process.env['CHANNEL_AUTOREPLY_WORKER_SECRET'], request.headers.get('x-estim-autoreply-secret'))) {
      return Response.json({ error: 'Åtkomst nekad.' }, { status: 401 });
    }
    // The scheduler supplies no job/company/recipient data. Do not decode attacker-controlled request bodies.
    const { channelAutoReplyFlagChannels } = await import('@/lib/channel-autoreply-flag.server');
    if (channelAutoReplyFlagChannels().length === 0) return Response.json({ enabled: false, processed: 0 });
    try {
      const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
      const { runConfiguredChannelAutoReplies } = await import('@/lib/channel-autoreply-worker.server');
      const result = await runConfiguredChannelAutoReplies(supabaseAdmin);
      return Response.json(result, { status: result.ready ? 200 : 503 });
    } catch {
      console.error('[channel-autoreply-worker]', { code: 'worker-failed' });
      return Response.json({ error: 'Autosvar kunde inte behandlas.' }, { status: 503 });
    }
  } } },
});