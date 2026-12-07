import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { persistChannelAutoReplySetting } from '@/lib/channel-autoreply-settings.server';

const whatsapp = { channel: 'whatsapp' as const, mode: 'deadline' as const, leadMinutes: null, waitMinutes: 120, quietFrom: 1260, quietTo: 420 };
const row = (o: Record<string, unknown> = {}) => ({ channel: 'whatsapp', mode: 'deadline', lead_minutes: null, wait_minutes: 120, quiet_from: 1260, quiet_to: 420, ...o });
function fake(...answers: { data: unknown; code?: string }[]) {
  const rpc = vi.fn(async () => { const a = answers.shift() ?? { data: null }; return { data: a.data, error: a.code ? { code: a.code } : null }; });
  return { db: { rpc } as unknown as SupabaseClient<Database>, rpc };
}
describe('owner-only settings returned-row validation', () => {
  it('saves the wait and quiet hours and accepts only the returned row', async () => {
    const f = fake({ data: row() });
    expect(await persistChannelAutoReplySetting(f.db, whatsapp)).toEqual(whatsapp);
    expect(f.rpc).toHaveBeenCalledWith('estim_save_channel_autoreply', { p_channel: 'whatsapp', p_mode: 'deadline', p_wait: 120, p_quiet_from: 1260, p_quiet_to: 420 });
  });
  it('caps a WhatsApp wait at 22 hours', async () => {
    const f = fake({ data: row({ wait_minutes: 1320 }) });
    await persistChannelAutoReplySetting(f.db, { ...whatsapp, waitMinutes: 2000 });
    expect(f.rpc).toHaveBeenCalledWith('estim_save_channel_autoreply', expect.objectContaining({ p_wait: 1320 }));
  });
  it('saves invalid quiet hours as off rather than guessing', async () => {
    const f = fake({ data: row({ quiet_from: null, quiet_to: null }) });
    await persistChannelAutoReplySetting(f.db, { ...whatsapp, quietFrom: 600, quietTo: 610 });
    expect(f.rpc).toHaveBeenCalledWith('estim_save_channel_autoreply', expect.objectContaining({ p_quiet_from: null, p_quiet_to: null }));
  });
  it('without the timing SQL, email without quiet hours saves as before', async () => {
    const f = fake({ data: null, code: 'PGRST202' }, { data: { channel: 'email', mode: 'deadline', lead_minutes: null, wait_minutes: 90 } });
    const saved = await persistChannelAutoReplySetting(f.db, { channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 90 });
    expect(saved).toEqual({ channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 90, quietFrom: null, quietTo: null });
    expect(f.rpc).toHaveBeenLastCalledWith('estim_set_channel_autoreply', { p_channel: 'email', p_mode: 'deadline', p_lead: null, p_wait: 90 });
  });
  it('without the timing SQL, quiet hours are refused instead of silently dropped', async () => {
    const f = fake({ data: null, code: 'PGRST202' });
    await expect(persistChannelAutoReplySetting(f.db, { channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120, quietFrom: 1260, quietTo: 420 })).rejects.toThrow('databasuppdatering');
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it('does not claim success without a returned row', async () => {
    await expect(persistChannelAutoReplySetting(fake({ data: null }).db, whatsapp)).rejects.toThrow('Inställningen kunde inte sparas');
  });
  it('does not claim success when the database denies owner permission', async () => {
    await expect(persistChannelAutoReplySetting(fake({ data: null, code: '42501' }).db, whatsapp)).rejects.toThrow('Bara ägaren');
  });
  it('does not claim success for another channel or different saved values', async () => {
    await expect(persistChannelAutoReplySetting(fake({ data: row({ channel: 'email' }) }).db, whatsapp)).rejects.toThrow('Inställningen kunde inte sparas');
    await expect(persistChannelAutoReplySetting(fake({ data: row({ wait_minutes: 60 }) }).db, whatsapp)).rejects.toThrow('Inställningen kunde inte sparas');
    await expect(persistChannelAutoReplySetting(fake({ data: row({ quiet_to: 360 }) }).db, whatsapp)).rejects.toThrow('Inställningen kunde inte sparas');
  });
});
