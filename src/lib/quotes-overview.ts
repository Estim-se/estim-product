import type { Thread } from '@/data/inbox';
import { calc } from './quote';
import { formatSwedishTimestamp } from './format-time';
import { quoteState } from './ui-status';

export type QuoteTab = 'utkast' | 'skickade' | 'vunna' | 'alla';
export const QUOTE_TABS: { id: QuoteTab; label: string }[] = [
  { id: 'utkast', label: 'Utkast' },
  { id: 'skickade', label: 'Skickade' },
  { id: 'vunna', label: 'Vunna' },
  { id: 'alla', label: 'Alla' },
];

/** Dates that exist only in stored data (real mode); demo threads carry none. */
export type QuoteMeta = { sentAt?: string; sentCh?: string; wonAt?: string };
export type QuoteThread = Thread & { q: NonNullable<Thread['q']> };

export const hasQuote = (t: Thread): t is QuoteThread => Boolean(t.q);

export function quoteTab(t: Thread): Exclude<QuoteTab, 'alla'> {
  const s = quoteState(t);
  return s === 'draft' ? 'utkast' : s === 'won' ? 'vunna' : 'skickade';
}

export function filterQuotes(threads: Thread[], tab: QuoteTab): QuoteThread[] {
  return threads.filter(hasQuote).filter(t => tab === 'alla' || quoteTab(t) === tab);
}

export function tabCounts(threads: Thread[]): Record<QuoteTab, number> {
  const quotes = threads.filter(hasQuote);
  const counts: Record<QuoteTab, number> = { utkast: 0, skickade: 0, vunna: 0, alla: quotes.length };
  for (const t of quotes) counts[quoteTab(t)]++;
  return counts;
}

const sameMonth = (iso: string, now: Date) => {
  const d = new Date(iso);
  return !Number.isNaN(d.getTime()) && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
};

/** Sent but not won quotes, and quotes won in the current month (only those with a known win date). */
export function quoteSummary(threads: Thread[], meta: ReadonlyMap<string, QuoteMeta>, now = new Date()) {
  let openTotal = 0, openCount = 0, wonTotal = 0, wonCount = 0, draftCount = 0;
  for (const t of threads.filter(hasQuote)) {
    const tab = quoteTab(t);
    if (tab === 'utkast') draftCount++;
    else if (tab === 'skickade') { openTotal += calc(t.q).betala; openCount++; }
    else {
      const wonAt = meta.get(t.id)?.wonAt;
      if (wonAt && sameMonth(wonAt, now)) { wonTotal += calc(t.q).betala; wonCount++; }
    }
  }
  return { openTotal, openCount, wonTotal, wonCount, draftCount, month: now.toLocaleDateString('sv-SE', { month: 'long' }) };
}

const CHANNEL_NAMES: Record<string, string> = { email: 'e-post', wa: 'WhatsApp', sms: 'SMS', form: 'formulär', sida: 'offertsidan', samtal: 'samtal' };

/** "skickad idag 14:32 via e-post" / "skickad 24 nov 11:20 via e-post"; without a stored date only the channel is shown. */
export function sentLabel(t: Thread, meta: QuoteMeta | undefined, now: Date = new Date()) {
  const ch = meta?.sentCh ?? [...t.msgs].reverse().find(m => m.quote)?.ch ?? t.ch;
  const via = CHANNEL_NAMES[ch] ?? ch;
  const when = formatSwedishTimestamp(meta?.sentAt, now, { lowercase: true });
  return `skickad${when ? ` ${when}` : ''} via ${via}`;
}

type DataShape = {
  messages: ReadonlyArray<{ thread_id: string; sent_at: string; channel?: string | null; attachments?: unknown; delivery_status?: string | null }>;
  audit: ReadonlyArray<{ event: string; created_at: string; after?: unknown }>;
};

/** Latest sent quote message and latest "won" audit event per thread, from the existing workspace read. */
export function quoteMetaFromData(data: DataShape | null | undefined): Map<string, QuoteMeta> {
  const meta = new Map<string, QuoteMeta>();
  if (!data) return meta;
  for (const m of data.messages) {
    if (m.delivery_status !== 'sent') continue;
    const att = Array.isArray(m.attachments) ? m.attachments : [];
    if (!att.some(a => typeof a === 'string' && a.startsWith('Offert'))) continue;
    const prev = meta.get(m.thread_id);
    if (!prev?.sentAt || prev.sentAt < m.sent_at) meta.set(m.thread_id, { ...prev, sentAt: m.sent_at, ...(m.channel ? { sentCh: m.channel } : {}) });
  }
  for (const a of data.audit) {
    if (a.event !== 'Jobb markerat som vunnet') continue;
    const tid = a.after && typeof a.after === 'object' ? (a.after as Record<string, unknown>)['thread_id'] : undefined;
    if (typeof tid !== 'string') continue;
    const prev = meta.get(tid);
    if (!prev?.wonAt || prev.wonAt < a.created_at) meta.set(tid, { ...prev, wonAt: a.created_at });
  }
  return meta;
}
