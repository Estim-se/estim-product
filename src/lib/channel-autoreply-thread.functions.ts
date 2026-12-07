import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

export const getThreadChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    // Only a channel the module handles now shows its toggle; others keep the existing control.
    const { activeChannelAutoReplyChannels } = await import('./channel-autoreply-flag.server');
    const active = await activeChannelAutoReplyChannels();
    if (active.length === 0) return { enabled: false as const };
    const { readThreadAutoReply } = await import('./channel-autoreply-thread.server');
    const current = await readThreadAutoReply(context.supabase, context.userId, data.threadId);
    if (!(active as string[]).includes(current.channel)) return { enabled: false as const };
    return { enabled: true as const, active: current.active, mode: current.mode, isOwner: current.isOwner };
  });

export const setThreadChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid(), active: z.boolean() }).parse(v); })
  .handler(async ({ data, context }) => {
    const { activeChannelAutoReplyChannels } = await import('./channel-autoreply-flag.server');
    const active = await activeChannelAutoReplyChannels();
    if (active.length === 0) throw new Error('Inställningen är inte aktiverad.');
    const { readThreadAutoReply, saveThreadAutoReply } = await import('./channel-autoreply-thread.server');
    const current = await readThreadAutoReply(context.supabase, context.userId, data.threadId);
    if (!(active as string[]).includes(current.channel)) throw new Error('Inställningen är inte aktiverad.');
    return saveThreadAutoReply(context.supabase, context.userId, data.threadId, data.active);
  });