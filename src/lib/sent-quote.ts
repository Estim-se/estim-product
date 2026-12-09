// The latest quote version actually sent to the customer, per conversation (table sent_quotes; flag QUOTE_PORTAL).
// Pure and browser-safe: loadWorkspace reads the rows under the signed-in user's RLS and keeps one per conversation.

import type { QuoteSnapshotLine, SentQuoteSnapshot } from './quote-delivery-flag';

export const SENT_QUOTE_COLUMNS =
  'thread_id,quote_nr,quote_version,decision,opened_at,decided_at,decided_reason,created_at,message_id,expires_at' as const;

export type SentQuoteRow = {
  thread_id: string;
  quote_nr: string;
  quote_version: number;
  decision: string;
  opened_at: string | null;
  decided_at: string | null;
  decided_reason: string | null;
  created_at: string;
  /** The message that carried this version, and when it stops being valid ("Dra in offert"). */
  message_id?: string | null;
  expires_at?: string | null;
};

/** What a conversation carries about its latest sent quote version. */
export type SentQuote = {
  nr: string;
  version: number;
  decision: string;
  openedAt: string | null;
  decidedAt: string | null;
  reason: string | null;
  messageId?: string;
  expiresAt?: string;
};

/** One row per conversation: the one with the latest created_at (the first one seen wins a tie). */
export function latestSentQuotes(rows: ReadonlyArray<SentQuoteRow>): SentQuoteRow[] {
  const latest = new Map<string, SentQuoteRow>();
  for (const row of rows) {
    const prev = latest.get(row.thread_id);
    if (!prev || Date.parse(row.created_at) > Date.parse(prev.created_at)) latest.set(row.thread_id, row);
  }
  return [...latest.values()];
}

export function toSentQuote(row: SentQuoteRow): SentQuote {
  return {
    nr: row.quote_nr,
    version: row.quote_version,
    decision: row.decision,
    openedAt: row.opened_at,
    decidedAt: row.decided_at,
    reason: row.decided_reason?.trim() || null,
    ...(row.message_id ? { messageId: row.message_id } : {}),
    ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
  };
}

// ---- What one sent message carried (flag SENT_QUOTE_VIEW, off by default) ----

/** The columns getSentQuoteForMessage reads from a message's sent_quotes row. */
export const SENT_QUOTE_VIEW_COLUMNS = 'quote_nr,quote_version,prisform,snapshot,pdf_path,accepted_pdf_path' as const;

/** One sent line, as stored in the snapshot. */
export type SentQuoteViewLine = Pick<QuoteSnapshotLine, 't' | 'q' | 'u' | 'p'> & { opt?: boolean };

/** What the Inbox box under a sent quote message shows: the price and lines the customer actually got. */
export type SentQuoteView = {
  nr: string;
  version: number;
  prisform: SentQuoteSnapshot['prisform'];
  job: string;
  lines: SentQuoteViewLine[];
  /** The customer was sent the add-on (snapshot add_on): its lines are part of the total and are listed. */
  addOn: boolean;
  betala: number;
  av: number;
  hasPdf: boolean;
};

/** enabled:false = flag off; sent:null = no usable row for the message. Both mean "show today's box". */
export type SentQuoteForMessage = { enabled: false } | { enabled: true; sent: SentQuoteView | null };

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A sent_quotes row as the box's view, or null when the stored snapshot cannot be trusted (missing totals or a
 * malformed line): the box then shows as without a row instead of a half-read price.
 */
export function toSentQuoteView(row: unknown): SentQuoteView | null {
  if (!record(row)) return null;
  const snapshot = row['snapshot'];
  if (!record(snapshot) || !record(snapshot['totals']) || !Array.isArray(snapshot['lines'])) return null;
  const betala = snapshot['totals']['betala'];
  const av = snapshot['totals']['av'];
  const nr = row['quote_nr'];
  const version = row['quote_version'];
  if (!finite(betala) || !finite(av) || typeof nr !== 'string' || !nr.trim() || !finite(version)) return null;
  const lines: SentQuoteViewLine[] = [];
  for (const line of snapshot['lines']) {
    if (!record(line)) return null;
    const { t, q, u, p, opt } = line;
    if (typeof t !== 'string' || typeof u !== 'string' || !finite(q) || !finite(p)) return null;
    lines.push(opt === true ? { t, q, u, p, opt: true } : { t, q, u, p });
  }
  const stored = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  return {
    nr,
    version,
    prisform: row['prisform'] === 'fast' ? 'fast' : 'ungefar',
    job: typeof snapshot['job'] === 'string' ? snapshot['job'] : '',
    lines,
    addOn: snapshot['add_on'] === true,
    betala,
    av,
    hasPdf: stored(row['pdf_path']) || stored(row['accepted_pdf_path']),
  };
}

/** Server flag SENT_QUOTE_VIEW: only `true` or `1` turns it on. */
export function isSentQuoteViewFlagOn(value: string | undefined | null): boolean {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}
