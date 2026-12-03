import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { AUTO_REPLY_TEXTS, canSetThreadAutoReply, type AutoReplyMode } from './channel-autoreply';

/** Uses the caller's RLS client; no privileged client or caller-supplied company/role. */
export async function readThreadAutoReply(db: SupabaseClient<Database>, userId: string, threadId: string) {
  const member = await db.from('company_members').select('company_id,role').eq('user_id', userId).single();
  if (member.error || !member.data) throw new Error('Kunde inte kontrollera behörigheten.');
  const companyId = member.data.company_id;
  const thread = await db.from('threads').select('id,channel,autopilot,whatsapp_auto_override').eq('id', threadId).eq('company_id', companyId).single();
  if (thread.error || !thread.data) throw new Error('Konversationen kunde inte läsas.');
  const channel = thread.data.channel === 'wa' ? 'whatsapp' : thread.data.channel;
  if (channel !== 'whatsapp' && channel !== 'email') throw new Error('Kanalen stöder inte autosvar.');
  const setting = await db.from('company_channel_autoreply').select('mode').eq('company_id', companyId).eq('channel', channel).maybeSingle();
  if (setting.error) throw new Error('Kunde inte läsa AI-inställningarna.');
  const mode = setting.data?.mode ?? 'off';
  if (mode !== 'off' && mode !== 'always' && mode !== 'deadline') throw new Error('Ogiltig AI-inställning.');
  const override = channel === 'whatsapp' ? thread.data.whatsapp_auto_override : thread.data.autopilot;
  return { companyId, channel, mode: mode as AutoReplyMode, isOwner: member.data.role === 'ägare', active: override ?? mode !== 'off' };
}

export async function assertThreadAutoReplyChange(db: SupabaseClient<Database>, userId: string, threadId: string, next: boolean) {
  const current = await readThreadAutoReply(db, userId, threadId);
  if (!canSetThreadAutoReply(next, current.mode, current.isOwner)) throw new Error(AUTO_REPLY_TEXTS.askOwner);
  return current;
}

export async function saveThreadAutoReply(db: SupabaseClient<Database>, userId: string, threadId: string, next: boolean) {
  const current = await assertThreadAutoReplyChange(db, userId, threadId, next);
  const result = await db.from('threads').update({ autopilot: next, ...(current.channel === 'whatsapp' ? { whatsapp_auto_override: next } : {}) })
    .eq('id', threadId).eq('company_id', current.companyId).select('id,autopilot').single();
  if (result.error || !result.data) throw new Error('Autosvaret kunde inte sparas.');
  return { active: result.data.autopilot };
}