import type { Thread } from '@/data/inbox';

const CHANNEL_ORDER = ['email', 'samtal', 'sms', 'wa', 'form', 'sida'];

/** Only communication channels present in the customer's threads/messages; SMS is disconnected. */
export function inboxChannels(threads: Pick<Thread, 'ch' | 'msgs'>[]): string[] {
  const present = new Set(threads.flatMap(t => [t.ch, ...t.msgs.flatMap(m => m.ch ? [m.ch] : [])]));
  present.delete('sms');
  return CHANNEL_ORDER.filter(ch => present.has(ch));
}