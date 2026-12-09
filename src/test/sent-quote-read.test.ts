import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { latestSentQuotes, type SentQuoteRow } from '@/lib/sent-quote';
import { readSentQuoteRows, SENT_QUOTE_MAX_PAGES, SENT_QUOTE_PAGE_SIZE } from '@/lib/sent-quote.server';

type Stored = SentQuoteRow & { id: string; company_id: string };
type Call = { table: string; columns: string; filters: [string, unknown][]; order: [string, boolean][]; range: [number, number] };

/** A fake database client: applies the filters, order and range it was given and never returns more than 1,000 rows. */
function fakeClient(stored: Stored[], failOnPage?: number) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, columns: '', filters: [], order: [], range: [0, 999] };
      const builder = {
        select(columns: string) { call.columns = columns; return builder; },
        eq(column: string, value: unknown) { call.filters.push([column, value]); return builder; },
        order(column: string, options: { ascending: boolean }) { call.order.push([column, options.ascending]); return builder; },
        range(from: number, to: number) {
          call.range = [from, to];
          calls.push(call);
          if (failOnPage === calls.length) return Promise.resolve({ data: null, error: { code: '57014' } });
          const rows = stored
            .filter(row => call.filters.every(([column, value]) => (row as Record<string, unknown>)[column] === value))
            .sort((a, b) => {
              for (const [column, ascending] of call.order) {
                const x = String((a as Record<string, unknown>)[column]), y = String((b as Record<string, unknown>)[column]);
                if (x !== y) return (x < y ? -1 : 1) * (ascending ? 1 : -1);
              }
              return 0;
            })
            .slice(from, Math.min(to + 1, from + 1000));
          return Promise.resolve({ data: rows, error: null });
        },
      };
      return builder;
    },
  };
  return { db: db as unknown as SupabaseClient<Database>, calls };
}

const C = 'company-1';
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
function row(n: number, thread: string, decision: string, company = C): Stored {
  return { id: `id-${String(n).padStart(6, '0')}`, company_id: company, thread_id: thread, quote_nr: '1', quote_version: n,
    decision, opened_at: null, decided_at: null, decided_reason: null, created_at: at(n) };
}

afterEach(() => vi.restoreAllMocks());

describe('readSentQuoteRows', () => {
  it('reads more than 1,000 rows over two pages and keeps the latest decision per thread', async () => {
    // Stored oldest first, so the newest rows are only found through the ordering.
    const stored: Stored[] = [
      row(1, 'old-only', 'declined'),           // only on page 2: lost with a single 1,000-row read
      row(2, 'both', 'declined'),               // page 2, superseded by a newer version on page 1
      ...Array.from({ length: 1200 }, (_, i) => row(10 + i, `t-${i % 50}`, 'pending')),
      row(5000, 'both', 'pending'),             // newest of all: page 1
      row(5001, 'other-company', 'declined', 'company-2'),
    ];
    const { db, calls } = fakeClient(stored);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const read = await readSentQuoteRows(db, C);

    expect(read.error).toBeNull();
    expect(read.data).toHaveLength(1203);
    expect(calls.map(c => c.range)).toEqual([[0, 999], [1000, 1999]]);
    for (const call of calls) {
      expect(call.table).toBe('sent_quotes');
      expect(call.filters).toEqual([['company_id', C]]);
      expect(call.order).toEqual([['created_at', false], ['id', false]]);
    }
    const latest = new Map(latestSentQuotes(read.data).map(r => [r.thread_id, r]));
    expect(latest.get('old-only')?.decision).toBe('declined');
    expect(latest.get('both')?.decision).toBe('pending');
    expect(latest.get('both')?.quote_version).toBe(5000);
    expect(latest.get('t-49')?.quote_version).toBe(1209);
    expect(latest.has('other-company')).toBe(false);
    expect(latest.size).toBe(52);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads one extra page when the last page is exactly full', async () => {
    const { db, calls } = fakeClient(Array.from({ length: SENT_QUOTE_PAGE_SIZE }, (_, i) => row(i, 't', 'pending')));
    const read = await readSentQuoteRows(db, C);
    expect(read.data).toHaveLength(1000);
    expect(calls.map(c => c.range)).toEqual([[0, 999], [1000, 1999]]);
  });

  it('stops after 20 pages with the newest rows and logs a warning without company or customer data', async () => {
    const total = SENT_QUOTE_MAX_PAGES * SENT_QUOTE_PAGE_SIZE + 5;
    const { db, calls } = fakeClient(Array.from({ length: total }, (_, i) => row(i, `t-${i}`, 'pending')));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const read = await readSentQuoteRows(db, C);

    expect(calls).toHaveLength(20);
    expect(read.error).toBeNull();
    expect(read.data).toHaveLength(20000);
    expect(read.data[0]?.quote_version).toBe(total - 1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[sent-quotes]', { code: 'page-limit', pages: 20, rows: 20000 });
  });

  it('fails the whole read when a later page fails', async () => {
    const { db } = fakeClient(Array.from({ length: 1500 }, (_, i) => row(i, 't', 'pending')), 2);
    const read = await readSentQuoteRows(db, C);
    expect(read.error).toEqual({ code: '57014' });
    expect(read.data).toEqual([]);
  });
});
