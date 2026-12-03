import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

export const getThreadChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    if (process.env['CHANNEL_AUTOREPLY'] !== '1') return { enabled: false as const };
    const { readThreadAutoReply } = await import('./channel-autoreply-thread.server');
    const current = await readThreadAutoReply(context.supabase, context.userId, data.threadId);
    return { enabled: true as const, active: current.active, mode: current.mode, isOwner: current.isOwner };
  });

export const setThreadChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid(), active: z.boolean() }).parse(v); })
  .handler(async ({ data, context }) => {
    if (process.env['CHANNEL_AUTOREPLY'] !== '1') throw new Error('Inställningen är inte aktiverad.');
    const { saveThreadAutoReply } = await import('./channel-autoreply-thread.server');
    return saveThreadAutoReply(context.supabase, context.userId, data.threadId, data.active);
  });