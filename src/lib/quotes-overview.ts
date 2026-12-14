import type { Thread } from '@/data/inbox';
import { calc } from './quote';
import { formatSwedishTimestamp } from './format-time';
import { quoteState, type UiStatus } from './ui-status';
import { addOnParentId, caseLabel, isCompletedCase } from './thread-cases';

export type QuoteTab = 'utkast' | 'skickade' | 'vunna' | 'avslutade' | 'alla';
export const QUOTE_TABS: { id: QuoteTab; label: string }[] = [
  { id: 'utkast', label: 'Utkast' },
  { id: 'skickade', label: 'Skickade' },
  { id: 'vunna', label: 'Vunna' },
  { id: 'alla', label: 'Alla' },
];
/** With QUOTE_PORTAL: the declined and the withdrawn quotes get their own tab, before Alla. With CASES: also the
 * completed cases. */
export const QUOTE_TABS_WITH_CLOSED: { id: QuoteTab; label: string }[] = [
  ...QUOTE_TABS.slice(0, 3), { id: 'avslutade', label: 'Avslutade' }, ...QUOTE_TABS.slice(3),
];
/** The tabs Offerter shows: Avslutade with QUOTE_PORTAL or CASES, otherwise today's four. */
export const quoteTabs = (portal: boolean, cases: boolean) => (portal || cases ? QUOTE_TABS_WITH_CLOSED : QUOTE_TABS);

/** Dates that exist only in stored data (real mode); demo threads carry none. */
export type QuoteMeta = { sentAt?: string; sentCh?: string; wonAt?: string };
export type QuoteThread = Thread & { q: NonNullable<Thread['q']> };

export const hasQuote = (t: Thread): t is QuoteThread => Boolean(t.q);

export function quoteTab(t: Thread): Exclude<QuoteTab, 'alla'> {
  // CASES: a completed case ("Avslutad") is closed whatever its quote state; without CASES no thread carries a case.
  return isCompletedCase(t) ? 'avslutade' : stateTab(t);
}

/** The tab from the quote state alone (today's rule). The key figures use it, so completing a won case keeps it won. */
function stateTab(t: Thread): Exclude<QuoteTab, 'alla'> {
  // The decision on the latest sent version: a new version sent after a decline or a withdrawal is pending, so it is
  // Skickade again.
  const s = quoteState(t, t.sentQuote?.decision);
  return s === 'draft' ? 'utkast' : s === 'won' ? 'vunna' : s === 'declined' || s === 'withdrawn' ? 'avslutade' : 'skickade';
}

export function filterQuotes(threads: Thread[], tab: QuoteTab): QuoteThread[] {
  return threads.filter(hasQuote).filter(t => tab === 'alla' || quoteTab(t) === tab);
}

export function tabCounts(threads: Thread[]): Record<QuoteTab, number> {
  const quotes = threads.filter(hasQuote);
  const counts: Record<QuoteTab, number> = { utkast: 0, skickade: 0, vunna: 0, avslutade: 0, alla: quotes.length };
  for (const t of quotes) counts[quoteTab(t)]++;
  return counts;
}

const sameMonth = (iso: string, now: Date) => {
  const d = new Date(iso);
  return !Number.isNaN(d.getTime()) && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
};

/** Sent quotes still waiting for an answer (not won, declined or withdrawn), declined ones (withdrawn ones are not counted as declined), and quotes won in the current month (only those with a known win date). */
export function quoteSummary(threads: Thread[], meta: ReadonlyMap<string, QuoteMeta>, now = new Date()) {
  let openTotal = 0, openCount = 0, wonTotal = 0, wonCount = 0, draftCount = 0, declinedCount = 0;
  for (const t of threads.filter(hasQuote)) {
    const tab = stateTab(t);
    if (tab === 'utkast') draftCount++;
    else if (tab === 'skickade') { openTotal += calc(t.q).betala; openCount++; }
    else if (tab === 'avslutade') { if (t.sentQuote?.decision === 'declined') declinedCount++; }
    else {
      const wonAt = meta.get(t.id)?.wonAt;
      if (wonAt && sameMonth(wonAt, now)) { wonTotal += calc(t.q).betala; wonCount++; }
    }
  }
  return { openTotal, openCount, wonTotal, wonCount, draftCount, declinedCount, month: now.toLocaleDateString('sv-SE', { month: 'long' }) };
}

const CHANNEL_NAMES: Record<string, string> = { email: 'e-post', wa: 'WhatsApp', sms: 'SMS', form: 'formulär', sida: 'offertsidan', samtal: 'samtal' };

/** "skickad idag 14:32 via e-post" / "skickad 24 nov 11:20 via e-post"; without a stored date only the channel is shown. */
export function sentLabel(t: Thread, meta: QuoteMeta | undefined, now: Date = new Date()) {
  const ch = meta?.sentCh ?? [...t.msgs].reverse().find(m => m.quote)?.ch ?? t.ch;
  const via = CHANNEL_NAMES[ch] ?? ch;
  const when = formatSwedishTimestamp(meta?.sentAt, now, { lowercase: true });
  return `skickad${when ? ` ${when}` : ''} via ${via}`;
}

/** "avböjd 3 dec 11:20"; without a stored time only the word. */
export function declinedLabel(decidedAt: string | null | undefined, now: Date = new Date()) {
  const when = formatSwedishTimestamp(decidedAt, now, { lowercase: true });
  return `avböjd${when ? ` ${when}` : ''}`;
}

/** CASES: "avslutad 3 dec 11:20" for a completed case; without a stored time only the word. */
export function completedLabel(completedAt: string | null | undefined, now: Date = new Date()) {
  const when = formatSwedishTimestamp(completedAt, now, { lowercase: true });
  return `avslutad${when ? ` ${when}` : ''}`;
}

/** CASES: the status a completed case shows instead of its quote state. */
export const COMPLETED_STATUS: UiStatus = { label: 'Avslutad', tone: 'neutral' };
export const caseStatus = (t: Thread): UiStatus | null => (isCompletedCase(t) ? COMPLETED_STATUS : null);

/** One row in Offerter: add-ons follow their main quote, indented (depth), with "Tillägg till #1002". */
export interface QuoteRow {
  thread: QuoteThread;
  depth: number;
  /** "Tillägg till #1002" on an add-on, null otherwise. */
  addOnLabel: string | null;
  /** On a main quote with add-ons: its own total and the total with its add-ons (calc betala); null otherwise. */
  totals: { own: number; withAddOns: number } | null;
}

// An add-on is counted with its main quote unless the customer declined it or it was withdrawn.
const countsAsAddOn = (t: QuoteThread) => {
  const decision = t.sentQuote?.decision;
  return decision !== 'declined' && decision !== 'withdrawn';
};

/**
 * The rows for one tab (CASES). `list` is the tab's quotes in order, `all` every thread. An add-on whose main quote is
 * in the same list follows it, indented; one whose main quote is elsewhere (another tab, a channel CASES does not
 * cover) stands alone with its label. A main quote with add-ons shows its total with and without them, counted over
 * all its add-ons (and theirs). Without cases every row is today's: depth 0, no label, no totals.
 */
export function quoteRows(list: QuoteThread[], all: Thread[]): QuoteRow[] {
  const quotes = all.filter(hasQuote);
  const byId = new Map(quotes.map(t => [t.id, t]));
  // Only a main quote of a covered channel (it has a case) gets add-ons under it; WhatsApp rows stay as today.
  const parentOf = (t: QuoteThread) => {
    const id = addOnParentId(t);
    return id && id !== t.id && byId.get(id)?.case ? id : null;
  };
  const childrenOf = (rows: QuoteThread[]) => {
    const map = new Map<string, QuoteThread[]>();
    for (const t of rows) {
      const p = parentOf(t);
      if (!p) continue;
      const list = map.get(p) ?? [];
      list.push(t);
      map.set(p, list);
    }
    return map;
  };
  const allChildren = childrenOf(quotes);
  const total = (t: QuoteThread, seen: Set<string>): number => {
    let sum = 0;
    for (const c of allChildren.get(t.id) ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (countsAsAddOn(c)) sum += calc(c.q).betala;
      sum += total(c, seen);
    }
    return sum;
  };
  const inList = new Set(list.map(t => t.id));
  const listChildren = childrenOf(list.filter(t => inList.has(parentOf(t) ?? '')));
  const rows: QuoteRow[] = [];
  const shown = new Set<string>();
  const visit = (t: QuoteThread, depth: number) => {
    if (shown.has(t.id)) return;
    shown.add(t.id);
    const own = calc(t.q).betala;
    const extra = allChildren.has(t.id) ? total(t, new Set([t.id])) : null;
    rows.push({
      thread: t,
      depth,
      addOnLabel: t.case?.kind === 'tillagg' ? caseLabel(t, quotes)?.text ?? null : null,
      totals: extra === null ? null : { own, withAddOns: own + extra },
    });
    for (const c of listChildren.get(t.id) ?? []) visit(c, depth + 1);
  };
  for (const t of list) if (!inList.has(parentOf(t) ?? '')) visit(t, 0);
  for (const t of list) visit(t, 0); // a loop in the data: whatever is left stands alone
  return rows;
}

/** "återkallad 3 dec 11:20"; without a stored time only the word. */
export function withdrawnLabel(decidedAt: string | null | undefined, now: Date = new Date()) {
  const when = formatSwedishTimestamp(decidedAt, now, { lowercase: true });
  return `återkallad${when ? ` ${when}` : ''}`;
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
