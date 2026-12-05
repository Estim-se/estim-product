import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { clampWaitFor, type AutoReplyChannel, type AutoReplyMode, type ChannelAutoReplySetting } from './channel-autoreply';
import { quietHours } from '../../supabase/functions/_shared/channel-autoreply-timing';

type Row = { channel: string; mode: string; lead_minutes: number | null; wait_minutes: number | null; quiet_from?: number | null; quiet_to?: number | null };
// Function or column missing because docs/channels/channel-autoreply-timing.sql is not applied yet.
const missingSql = (code: string | undefined) => code === 'PGRST202' || code === '42883' || code === '42703' || code === 'PGRST204';

export function settingFromRow(r: Row): ChannelAutoReplySetting {
  return { channel: r.channel as AutoReplyChannel, mode: r.mode as AutoReplyMode, leadMinutes: r.lead_minutes, waitMinutes: r.wait_minutes,
    quietFrom: r.quiet_from ?? null, quietTo: r.quiet_to ?? null };
}

/** Reads the company's settings under the caller's RLS; without the timing SQL it reads the original columns. */
export async function readChannelAutoReplySettings(db: SupabaseClient<Database>, companyId: string): Promise<ChannelAutoReplySetting[]> {
  const client = db as unknown as SupabaseClient;
  const full = await client.from('company_channel_autoreply').select('channel,mode,lead_minutes,wait_minutes,quiet_from,quiet_to').eq('company_id', companyId);
  if (!full.error) return ((full.data ?? []) as Row[]).map(settingFromRow);
  if (!missingSql(full.error.code)) { console.error('channel-autoreply', { stage: 'read', code: full.error.code }); throw new Error('Kunde inte läsa AI-inställningarna.'); }
  const basic = await client.from('company_channel_autoreply').select('channel,mode,lead_minutes,wait_minutes').eq('company_id', companyId);
  if (basic.error) { console.error('channel-autoreply', { stage: 'read', code: basic.error.code }); throw new Error('Kunde inte läsa AI-inställningarna.'); }
  return ((basic.data ?? []) as Row[]).map(settingFromRow);
}

export async function persistChannelAutoReplySetting(db: SupabaseClient<Database>, setting: ChannelAutoReplySetting) {
  const quiet = quietHours(setting.quietFrom, setting.quietTo);
  const wait = clampWaitFor(setting.channel, setting.waitMinutes);
  const client = db as unknown as SupabaseClient;
  // WhatsApp now waits like email (at most 22 hours); the older "before the window closes" timing is cleared.
  let res = await client.rpc('estim_save_channel_autoreply', { p_channel: setting.channel, p_mode: setting.mode, p_wait: wait,
    p_quiet_from: quiet?.from ?? null, p_quiet_to: quiet?.to ?? null });
  let expected = { wait, quietFrom: quiet?.from ?? null, quietTo: quiet?.to ?? null };
  if (res.error && missingSql(res.error.code) && setting.channel === 'email' && !quiet) {
    // Timing SQL not applied yet: email without quiet hours saves exactly as before.
    res = await client.rpc('estim_set_channel_autoreply', { p_channel: 'email', p_mode: setting.mode, p_lead: null, p_wait: wait });
    expected = { wait, quietFrom: null, quietTo: null };
  }
  const row = res.data as Row | null;
  if (res.error || !row || row.channel !== setting.channel || row.mode !== setting.mode || row.lead_minutes !== null ||
      row.wait_minutes !== expected.wait || (row.quiet_from ?? null) !== expected.quietFrom || (row.quiet_to ?? null) !== expected.quietTo) {
    console.error('channel-autoreply', { stage: 'save', code: res.error?.code ?? 'no-matching-returned-row' });
    if (res.error && missingSql(res.error.code)) throw new Error('Inställningen kräver en databasuppdatering. Kontakta supporten.');
    throw new Error(res.error?.code === '42501' ? 'Bara ägaren kan ändra AI-inställningarna.' : 'Inställningen kunde inte sparas. Försök igen.');
  }
  return settingFromRow(row);
}
