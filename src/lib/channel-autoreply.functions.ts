// Channel auto-reply server functions (flag CHANNEL_AUTOREPLY lists the channels). Reads run under the user's own client (RLS);
// saving goes through estim_save_channel_autoreply (owner role enforced in the database; see channel-autoreply-settings.server).
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import { type ChannelAutoReplyStatus } from './channel-autoreply';

const activeChannels = async () => (await import('./channel-autoreply-flag.server')).activeChannelAutoReplyChannels();

export const getChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ChannelAutoReplyStatus> => {
    const channels = await activeChannels();
    if (channels.length === 0) return { enabled: false };
    const member = await context.supabase.from('company_members').select('company_id').eq('user_id', context.userId).single();
    if (member.error || !member.data) throw new Error('Kunde inte kontrollera företaget.');
    const { readChannelAutoReplySettings } = await import('./channel-autoreply-settings.server');
    const settings = await readChannelAutoReplySettings(context.supabase, member.data.company_id);
    return { enabled: true, channels, settings: settings.filter(s => channels.includes(s.channel)) };
  });

export const saveChannelAutoReply = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ channel: z.enum(['whatsapp', 'email']), mode: z.enum(['off', 'always', 'deadline']), leadMinutes: z.number().int().nullable(), waitMinutes: z.number().int().nullable(), quietFrom: z.number().int().min(0).max(1439).nullable().optional(), quietTo: z.number().int().min(0).max(1439).nullable().optional() }).parse(v); })
  .handler(async ({ data, context }) => {
    if (!(await activeChannels()).includes(data.channel)) throw new Error('Inställningen är inte aktiverad.');
    const { persistChannelAutoReplySetting } = await import('./channel-autoreply-settings.server');
    const saved = await persistChannelAutoReplySetting(context.supabase, data);
    return { ok: true, setting: saved };
  });
