// Channel auto-reply server functions (flag CHANNEL_AUTOREPLY). Reads run under the user's own client (RLS);
// saving goes through estim_set_channel_autoreply, which enforces the owner role in the database.
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import { type AutoReplyChannel, type AutoReplyMode, type ChannelAutoReplyStatus } from './channel-autoreply';

const enabled = () => process.env['CHANNEL_AUTOREPLY'] === '1';

export const getChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ChannelAutoReplyStatus> => {
    if (!enabled()) return { enabled: false };
    const member = await context.supabase.from('company_members').select('company_id').eq('user_id', context.userId).single();
    if (member.error || !member.data) throw new Error('Kunde inte kontrollera företaget.');
    const res = await context.supabase.from('company_channel_autoreply').select('channel,mode,lead_minutes,wait_minutes').eq('company_id', member.data.company_id);
    if (res.error) { console.error('channel-autoreply', { stage: 'read', code: res.error.code }); throw new Error('Kunde inte läsa AI-inställningarna.'); }
    return { enabled: true, settings: (res.data ?? []).map(r => ({ channel: r.channel as AutoReplyChannel, mode: r.mode as AutoReplyMode, leadMinutes: r.lead_minutes, waitMinutes: r.wait_minutes })) };
  });

export const saveChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ channel: z.enum(['whatsapp', 'email']), mode: z.enum(['off', 'always', 'deadline']), leadMinutes: z.number().int().nullable(), waitMinutes: z.number().int().nullable() }).parse(v); })
  .handler(async ({ data, context }) => {
    if (!enabled()) throw new Error('Inställningen är inte aktiverad.');
    const { persistChannelAutoReplySetting } = await import('./channel-autoreply-settings.server');
    const saved = await persistChannelAutoReplySetting(context.supabase, data);
    return { ok: true, setting: saved };
  });
