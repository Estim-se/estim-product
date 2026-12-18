// Pure selections for the Hem start page (flag VITE_NEW_UI). Reads existing state only; never sends or changes data.
import { waitingThreads, type Thread } from '@/data/inbox';
import type { Draft } from './estim-store';
import { waHoursLeft } from './channel-rules';
import { filterQuotes } from './quotes-overview';
import { activeInList, conversationEntries, conversationKey, conversationView } from './case-conversations';

/** True when a case (flag CASES) waits for the person outside the normal waiting statuses: a choice ('vantar'), or a
 * follow-up draft on a won case (won cases stay open under CASES). Always false when CASES is off. */
function caseWaiting(t: Thread, drafts: Record<string, Draft>): boolean {
  const conv = t.case?.conversation;
  if (!conv) return false;
  if (conv.choice?.state === 'vantar') return true;
  if (t.status === 'vunnen') {
    const d = drafts[t.id];
    return Boolean(d && (d.text.trim() || d.manual || d.edited || d.warn?.length || d.busy));
  }
  return false;
}

/**
 * Everything that waits for the person, once per conversation: the menu's number and the inbox's "Väntar på dig".
 * Without cases this is exactly waitingThreads. With CASES it also holds what Hem lists under Svarsutkast (a draft on a
 * won case, a pending case choice), so the menu's number is never below Hem's.
 */
export function waitingForPerson<T extends Thread>(threads: readonly T[], drafts: Record<string, Draft>): T[] {
  const list = threads.filter(t => t.status === 'svar' || (t.status === 'oppnad' && !t.autopilot) || caseWaiting(t, drafts));
  if (!list.some(t => t.case?.conversation)) return list;
  const seen = new Set<string>();
  return list.filter(t => { const key = conversationKey(t); if (seen.has(key)) return false; seen.add(key); return true; });
}

/** Threads with a draft waiting for a person's approval, in the order the threads are given. With CASES on, multi-case
 * conversations appear once (for their answering case) and won-case drafts or pending case choices are included. */
export function pendingDraftThreads(threads: Thread[], drafts: Record<string, Draft>, now = Date.now()) {
  const base = new Set(waitingThreads(threads).filter(t => Boolean(drafts[t.id])).map(t => t.id));
  const raw = threads.filter(t => base.has(t.id) || caseWaiting(t, drafts));
  let list = raw;
  if (raw.some(t => t.case?.conversation)) {
    const seen = new Set<string>();
    list = [];
    for (const t of raw) {
      const key = conversationKey(t);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!t.case?.conversation) { list.push(t); continue; }
      const view = conversationView(threads, t, drafts);
      const rep = view && (base.has(view.drafting.id) || caseWaiting(view.drafting, drafts) || Boolean(drafts[view.drafting.id]))
        ? view.drafting
        : t;
      list.push(rep);
    }
  }
  // Urgent first: WhatsApp replies whose 24 h window is still open, least time left first; the rest keep their order.
  const left = (t: Thread) => drafts[t.id]?.ch === 'wa' ? waHoursLeft(t.waLast, now) : null;
  const urgent = list.filter(t => left(t) !== null).sort((a, b) => left(a)! - left(b)!);
  return [...urgent, ...list.filter(t => left(t) === null)];
}

/** Unread requests; a job marked as won is finished unless CASES keeps it open for follow-up questions. */
export function unreadThreads(threads: Thread[]) {
  const list = threads.filter(t => !t.read && activeInList(t));
  if (!list.some(t => t.case?.conversation)) return list;
  return conversationEntries(list);
}

/** Quotes that have been sent to the customer and are not yet won. */
export function sentQuoteThreads(threads: Thread[]) {
  return threads.filter(t => t.q && t.status !== 'vunnen' && t.msgs.some(m => m.quote));
}

/** All quote drafts to review, including those attached to a pending reply, matching Offerter and Hem's totals. */
export function quoteDraftThreads(threads: Thread[]) {
  return filterQuotes(threads, 'utkast');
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
