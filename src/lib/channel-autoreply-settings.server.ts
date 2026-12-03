import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { clampLead, clampWait, type ChannelAutoReplySetting } from './channel-autoreply';

export async function persistChannelAutoReplySetting(db: SupabaseClient<Database>, setting: ChannelAutoReplySetting) {
  const lead = setting.channel === 'whatsapp' ? clampLead(setting.leadMinutes) : null;
  const wait = setting.channel === 'email' ? clampWait(setting.waitMinutes) : null;
  const res = await db.rpc('estim_set_channel_autoreply', { p_channel: setting.channel, p_mode: setting.mode,
    // The generated RPC signature omits SQL nullability on these two optional channel-specific fields.
    p_lead: lead as unknown as number, p_wait: wait as unknown as number });
  if (res.error || !res.data || res.data.channel !== setting.channel || res.data.mode !== setting.mode ||
      res.data.lead_minutes !== lead || res.data.wait_minutes !== wait) {
    console.error('channel-autoreply', { stage: 'save', code: res.error?.code ?? 'no-matching-returned-row' });
    throw new Error(res.error?.code === '42501' ? 'Bara ägaren kan ändra AI-inställningarna.' : 'Inställningen kunde inte sparas. Försök igen.');
  }
  return { channel: setting.channel, mode: setting.mode, leadMinutes: res.data.lead_minutes, waitMinutes: res.data.wait_minutes };
}