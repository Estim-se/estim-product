// Server-side view of which channels the auto-reply module handles right now: listed in CHANNEL_AUTOREPLY and the
// scheduled worker has run recently. Channels outside that keep today's settings, toggle and automatic send.
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  autoReplyChannelOfThread,
  channelAutoReplyWorkerLive,
  parseChannelAutoReplyFlag,
  type ChannelAutoReplyFlagChannel,
} from '../../supabase/functions/_shared/channel-autoreply-flag';

export const channelAutoReplyFlagChannels = () => parseChannelAutoReplyFlag(process.env['CHANNEL_AUTOREPLY']);

// The settings screen and every open conversation ask; one liveness read per 30 seconds is enough.
const LIVE_CACHE_MS = 30_000;
let liveCache: { at: number; live: boolean } | null = null;

export function resetChannelAutoReplyLiveCache() { liveCache = null; }

async function workerLive(): Promise<boolean> {
  const now = Date.now();
  if (liveCache && now - liveCache.at < LIVE_CACHE_MS) return liveCache.live;
  // The liveness function returns one boolean and no company data; it is granted to service_role only.
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const client = supabaseAdmin as unknown as SupabaseClient;
  const live = await channelAutoReplyWorkerLive((name, args) => client.rpc(name, args));
  liveCache = { at: now, live };
  return live;
}

/** Channels the module handles now. Empty when the flag lists none or the worker has not run recently. */
export async function activeChannelAutoReplyChannels(): Promise<ChannelAutoReplyFlagChannel[]> {
  const listed = channelAutoReplyFlagChannels();
  if (listed.length === 0) return [];
  return await workerLive() ? listed : [];
}

/** Whether a conversation's auto-reply choice belongs to the module (true) or to the existing controls (false). */
export async function threadUsesChannelAutoReply(db: SupabaseClient, threadId: string, companyId: string): Promise<boolean> {
  const active = await activeChannelAutoReplyChannels();
  if (active.length === 0) return false;
  const thread = await db.from('threads').select('channel').eq('id', threadId).eq('company_id', companyId).maybeSingle();
  if (thread.error) throw new Error('Konversationen kunde inte läsas.');
  const channel = autoReplyChannelOfThread((thread.data as { channel?: unknown } | null)?.channel);
  return channel !== null && active.includes(channel);
}
