// Which channels the new auto-reply module handles (flag CHANNEL_AUTOREPLY). Zero dependencies, so both the Edge
// Functions and the app server import it.
//
//   unset, "" or "0"  -> no channel: every channel keeps today's behaviour
//   "email"           -> only email uses the module; WhatsApp keeps the existing auto-send and its settings
//   "email,whatsapp"  -> both channels (also "1", kept for the earlier on/off form)
//
// A listed channel only takes over once the scheduled worker has run recently (estim_channel_autoreply_worker_live),
// so setting the flag before the schedule exists changes nothing.

export type ChannelAutoReplyFlagChannel = 'whatsapp' | 'email';

const ALL: readonly ChannelAutoReplyFlagChannel[] = ['whatsapp', 'email'];

export function parseChannelAutoReplyFlag(value: string | undefined | null): ChannelAutoReplyFlagChannel[] {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === '1') return [...ALL];
  const parts = raw.split(',').map(part => part.trim()).filter(Boolean);
  return ALL.filter(channel => parts.includes(channel));
}

/** Maps a thread's stored channel ("wa", "email", ...) to the module's channel name, or null when unsupported. */
export function autoReplyChannelOfThread(channel: unknown): ChannelAutoReplyFlagChannel | null {
  if (channel === 'wa' || channel === 'whatsapp') return 'whatsapp';
  if (channel === 'email') return 'email';
  return null;
}

type LivenessRpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;

/** True only when the scheduled worker ran within the database's window. Any error or missing SQL counts as not live. */
export async function channelAutoReplyWorkerLive(rpc: LivenessRpc): Promise<boolean> {
  try {
    const result = await rpc('estim_channel_autoreply_worker_live', {});
    return !result.error && result.data === true;
  } catch {
    return false;
  }
}
