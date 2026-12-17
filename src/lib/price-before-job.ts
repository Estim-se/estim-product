// PRICE_BEFORE_NEW_JOB (test mode, parts email and whatsapp, off by default): when a price (or "Gör ni detta?") is
// asked for in a conversation whose new job also waits for the craftsman's choice, the price comes first. A job the
// craftsman declines needs no choice; one they price gets the choice afterwards. Pure rules, shared by every view.
import { featurePartVisible } from './feature-flag';
import { canUseAiDraft } from './can-use-ai-draft';
import { jobAskVisible } from './job-bank';
import { priceGapVisible } from './price-gap';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';

type WorkspaceLike = Parameters<typeof featurePartVisible>[0] & { data?: { priceGapChannels?: readonly string[] | null } | null | undefined };
type DraftLike = Parameters<typeof jobAskVisible>[2];

export function priceBeforeJobOn(workspace: WorkspaceLike, channel: unknown): boolean {
  const part = threadChannel(channel);
  return part !== null && featurePartVisible(workspace, 'PRICE_BEFORE_NEW_JOB', part);
}

/** True while the price box or "Gör ni detta?" is shown for this draft and the flag covers the channel. */
export function priceWaitsFirst(workspace: WorkspaceLike, thread: { ch: unknown; msgs: readonly { from: string }[] }, draft: DraftLike): boolean {
  if (!priceBeforeJobOn(workspace, thread.ch) || !canUseAiDraft(thread.msgs)) return false;
  return jobAskVisible(workspace as never, thread.ch, draft).length > 0
    || priceGapVisible(workspace.data?.priceGapChannels as never, thread.ch as never, draft as never).length > 0;
}

const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The craftsman said no to the whole job: "Tacka nej till hela förfrågan", or every item of the interpreted job is
 * declined. With an unreadable or empty interpretation only the explicit "all" counts.
 */
export function declinesWholeJob(interpretation: unknown, declined: readonly string[], all: boolean): boolean {
  if (all) return true;
  const items = interpretation && typeof interpretation === 'object' ? (interpretation as { items?: unknown }).items : null;
  if (!Array.isArray(items) || !items.length || !declined.length) return false;
  const no = new Set(declined.map(key));
  return items.every(raw => {
    const name = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['moment_name'] : null;
    return typeof name === 'string' && no.has(key(name));
  });
}
