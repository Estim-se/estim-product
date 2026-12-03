import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { persistChannelAutoReplySetting } from '@/lib/channel-autoreply-settings.server';

const setting = { channel: 'whatsapp' as const, mode: 'deadline' as const, leadMinutes: 120, waitMinutes: null };
function fake(data: unknown, code: string | null = null) {
  const rpc = vi.fn(async () => ({ data, error: code ? { code } : null }));
  return { db: { rpc } as unknown as SupabaseClient<Database>, rpc };
}
describe('owner-only settings returned-row validation', () => {
  it('accepts only the returned saved channel, mode and time', async () => {
    const f = fake({ channel: 'whatsapp', mode: 'deadline', lead_minutes: 120, wait_minutes: null });
    expect(await persistChannelAutoReplySetting(f.db, setting)).toEqual(setting);
    expect(f.rpc).toHaveBeenCalledWith('estim_set_channel_autoreply', { p_channel: 'whatsapp', p_mode: 'deadline', p_lead: 120, p_wait: null });
  });
  it('does not claim success without a returned row', async () => {
    await expect(persistChannelAutoReplySetting(fake(null).db, setting)).rejects.toThrow('Inställningen kunde inte sparas');
  });
  it('does not claim success when the database denies owner permission', async () => {
    await expect(persistChannelAutoReplySetting(fake(null, '42501').db, setting)).rejects.toThrow('Bara ägaren');
  });
  it('does not claim success for another channel', async () => {
    await expect(persistChannelAutoReplySetting(fake({ channel: 'email', mode: 'deadline', lead_minutes: 120, wait_minutes: null }).db, setting)).rejects.toThrow('Inställningen kunde inte sparas');
  });
  it('does not claim success when the saved lead differs from the requested two hours', async () => {
    await expect(persistChannelAutoReplySetting(fake({ channel: 'whatsapp', mode: 'deadline', lead_minutes: 60, wait_minutes: null }).db, setting)).rejects.toThrow('Inställningen kunde inte sparas');
  });
});