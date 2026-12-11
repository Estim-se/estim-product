import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { saveThreadAutoReply } from '@/lib/channel-autoreply-thread.server';

function fake({ role = 'medarbetare', mode = 'off', channel = 'wa', failRead = false, failWrite = false } = {}) {
  const update = vi.fn();
  const filters: [string, unknown][] = [];
  const db = { from(table: string) {
    let writing = false;
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn((key: string, value: unknown) => { filters.push([key, value]); return chain; }),
      update: vi.fn((payload: unknown) => { writing = true; update(payload); return chain; }),
      single: vi.fn(async () => {
        if (writing) return { data: failWrite ? null : { id: 'thread', autopilot: true }, error: failWrite ? { code: '42501' } : null };
        if (table === 'company_members') return { data: { company_id: 'company', role }, error: null };
        return { data: { id: 'thread', channel, autopilot: false, whatsapp_auto_override: null }, error: null };
      }),
      maybeSingle: vi.fn(async () => ({ data: { mode }, error: failRead ? { code: '42501' } : null })),
    };
    return chain;
  } } as unknown as SupabaseClient<Database>;
  return { db, update, filters };
}

describe('server-enforced conversation auto-reply permissions', () => {
  it('refuses a member enabling when the company is off, without writing', async () => {
    const f = fake();
    await expect(saveThreadAutoReply(f.db, 'user', 'thread', true)).rejects.toThrow('Be ägaren');
    expect(f.update).not.toHaveBeenCalled();
  });
  it('allows an owner enabling when the company is off', async () => {
    const f = fake({ role: 'ägare' });
    await saveThreadAutoReply(f.db, 'user', 'thread', true);
    expect(f.update).toHaveBeenCalledWith({ autopilot: true, whatsapp_auto_override: true });
    expect(f.filters).toContainEqual(['company_id', 'company']);
    expect(f.filters).toContainEqual(['user_id', 'user']);
  });
  it('refuses a member disabling, without writing (no emergency stop for employees)', async () => {
    const f = fake({ mode: 'always' });
    await expect(saveThreadAutoReply(f.db, 'user', 'thread', false)).rejects.toThrow('Be ägaren');
    expect(f.update).not.toHaveBeenCalled();
  });
  it('refuses a member enabling with the company deadline mode', async () => {
    const f = fake({ mode: 'deadline' });
    await expect(saveThreadAutoReply(f.db, 'user', 'thread', true)).rejects.toThrow('Be ägaren');
    expect(f.update).not.toHaveBeenCalled();
  });
  it('allows an owner to disable', async () => {
    const f = fake({ role: 'ägare', mode: 'always' });
    await saveThreadAutoReply(f.db, 'user', 'thread', false);
    expect(f.update).toHaveBeenCalledWith({ autopilot: false, whatsapp_auto_override: false });
  });
  it('email toggles never modify the WhatsApp override', async () => {
    const f = fake({ role: 'ägare', mode: 'always', channel: 'email' });
    await saveThreadAutoReply(f.db, 'user', 'thread', true);
    expect(f.update).toHaveBeenCalledWith({ autopilot: true });
  });
  it('does not treat a failed settings read as permission to send', async () => {
    const f = fake({ failRead: true, role: 'ägare' });
    await expect(saveThreadAutoReply(f.db, 'user', 'thread', true)).rejects.toThrow('Kunde inte läsa');
    expect(f.update).not.toHaveBeenCalled();
  });
  it('a denied or no-row save cannot report success', async () => {
    const f = fake({ role: 'ägare', failWrite: true });
    await expect(saveThreadAutoReply(f.db, 'user', 'thread', true)).rejects.toThrow('Be ägaren');
  });
});