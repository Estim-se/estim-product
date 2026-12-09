// Pure selections for the Hem start page (flag VITE_NEW_UI). Reads existing state only; never sends or changes data.
import { waitingThreads, type Thread } from '@/data/inbox';
import type { Draft } from './estim-store';
import { waHoursLeft } from './channel-rules';

/** Threads with a draft waiting for a person's approval, in the order the threads are given. */
export function pendingDraftThreads(threads: Thread[], drafts: Record<string, Draft>, now = Date.now()) {
  const list = waitingThreads(threads).filter(t => Boolean(drafts[t.id]));
  // Urgent first: WhatsApp replies whose 24 h window is still open, least time left first; the rest keep their order.
  const left = (t: Thread) => drafts[t.id]?.ch === 'wa' ? waHoursLeft(t.waLast, now) : null;
  const urgent = list.filter(t => left(t) !== null).sort((a, b) => left(a)! - left(b)!);
  return [...urgent, ...list.filter(t => left(t) === null)];
}

/** Unread requests; a job marked as won is finished and is not a new request. */
export function unreadThreads(threads: Thread[]) {
  return threads.filter(t => !t.read && t.status !== 'vunnen');
}

/** Quotes that have been sent to the customer and are not yet won. */
export function sentQuoteThreads(threads: Thread[]) {
  return threads.filter(t => t.q && t.status !== 'vunnen' && t.msgs.some(m => m.quote));
}

/** Quotes not yet sent to the customer (drafts to review), skipping those already attached to a pending reply. */
export function quoteDraftThreads(threads: Thread[], drafts: Record<string, Draft>) {
  const pending = new Set(pendingDraftThreads(threads, drafts).filter(t => t.q && drafts[t.id]?.att.some(a => a.startsWith('Offert'))).map(t => t.id));
  return threads.filter(t => t.q && t.status !== 'vunnen' && !t.msgs.some(m => m.quote) && !pending.has(t.id));
}

type MessageRow = { thread_id: string; from: string; sent_at: string; attachments: unknown; delivery_status?: string | null };

/** Whole days since the latest delivered quote message in the thread, or null when no dated quote message exists. */
export function daysSinceQuoteSent(threadId: string, messages: MessageRow[], now = Date.now()) {
  let latest: number | null = null;
  for (const m of messages) {
    if (m.thread_id !== threadId || m.from === 'customer' || m.delivery_status !== 'sent') continue;
    const att = Array.isArray(m.attachments) ? m.attachments : [];
    if (!att.some(a => typeof a === 'string' && a.startsWith('Offert'))) continue;
    const at = Date.parse(m.sent_at);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest === null ? null : Math.max(0, Math.floor((now - latest) / 86400000));
}

export function sentAgoText(days: number) {
  return days === 0 ? 'Skickad i dag' : days === 1 ? 'Skickad för 1 dag sedan' : `Skickad för ${days} dagar sedan`;
}

/** Movement (px) between press and release above which a press on a Hem row is a swipe or scroll, not a tap. */
export const ROW_TAP_SLOP = 10;
/** Controls and areas inside a Hem row that handle their own presses, so a press there never toggles the row. */
export const ROW_TAP_IGNORE = 'button, a, input, textarea, select, label, summary, [role="button"], [role="menuitem"], [contenteditable="true"], .v2-hem-review';

/** True when a press on a Hem row should open (or close) its review: released near where it started (a swipe or scroll
 * moves further), with no text selected. Without a recorded start (keyboard, synthetic clicks) it counts as a tap. */
export function isRowTap(start: { x: number; y: number } | null, end: { x: number; y: number }, selectedText = ''): boolean {
  if (selectedText.trim()) return false;
  const moved = start ? Math.hypot(end.x - start.x, end.y - start.y) : 0;
  return !Number.isFinite(moved) || moved <= ROW_TAP_SLOP;
}
