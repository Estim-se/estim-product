// The latest quote version actually sent to the customer, per conversation (table sent_quotes; flag QUOTE_PORTAL).
// Pure and browser-safe: loadWorkspace reads the rows under the signed-in user's RLS and keeps one per conversation.

export const SENT_QUOTE_COLUMNS =
  'thread_id,quote_nr,quote_version,decision,opened_at,decided_at,decided_reason,created_at' as const;

export type SentQuoteRow = {
  thread_id: string;
  quote_nr: string;
  quote_version: number;
  decision: string;
  opened_at: string | null;
  decided_at: string | null;
  decided_reason: string | null;
  created_at: string;
};

/** What a conversation carries about its latest sent quote version. */
export type SentQuote = {
  nr: string;
  version: number;
  decision: string;
  openedAt: string | null;
  decidedAt: string | null;
  reason: string | null;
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
  };
}
