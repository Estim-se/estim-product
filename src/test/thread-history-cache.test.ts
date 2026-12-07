import { describe, expect, it, vi } from 'vitest';
import { createThreadHistoryCache, type HistoryReaders } from '@/lib/thread-history-cache';

const msg = (n: number) => ({ id: `m${String(n).padStart(3, '0')}`, thread_id: 't1', sent_at: `2026-12-01T10:${String(n).padStart(2, '0')}:00Z`, created_at: `2026-12-01T10:${String(n).padStart(2, '0')}:00Z` });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
const flush = () => new Promise(r => setTimeout(r, 0));

function setup(total = 50, page = 30) {
  let newest = total;
  const readers: HistoryReaders = {
    readNewest: vi.fn(async () => ({ messages: range(Math.max(1, newest - page + 1), newest) as never, quotes: [], audit: [], hasOlder: newest > page })),
    readOlder: vi.fn(async (_id: string, before: { id: string }) => {
      const end = Number(before.id.slice(1)) - 1, from = Math.max(1, end - page + 1);
      return { messages: range(from, end) as never, hasOlder: from > 1 };
    }),
  };
  const onChange = vi.fn();
  const cache = createThreadHistoryCache(readers, onChange);
  return { cache, readers, onChange, arrive: (n: number) => { newest += n; } };
}

describe('opened conversations, page by page', () => {
  it('opens with the newest page and reuses it until the workspace changes', async () => {
    const f = setup();
    const close = f.cache.open('t1', 'v1'); await flush();
    expect(f.cache.info('t1')).toMatchObject({ loaded: true, hasOlder: true, oldest: { id: 'm021' } });
    close();
    f.cache.open('t1', 'v1'); await flush();
    expect(f.readers.readNewest).toHaveBeenCalledTimes(1);
    f.cache.open('t1', 'v2'); await flush();
    expect(f.readers.readNewest).toHaveBeenCalledTimes(2);
  });

  it('after a change re-reads only open conversations, and keeps the older pages already read', async () => {
    const f = setup();
    const close = f.cache.open('t1', 'v1'); await flush();
    await f.cache.loadOlder('t1');
    expect(f.cache.info('t1')).toMatchObject({ hasOlder: false, oldest: { id: 'm001' } });
    f.arrive(2);
    f.cache.changed('v2'); await flush();
    expect(f.cache.histories().get('t1')?.messages.map(m => m.id).slice(-2)).toEqual(['m051', 'm052']);
    expect(f.cache.histories().get('t1')?.messages).toHaveLength(52);
    expect(f.cache.info('t1').hasOlder).toBe(false);
    close();
    f.cache.changed('v3'); await flush();
    expect(f.readers.readNewest).toHaveBeenCalledTimes(2);
  });

  it('reads older pages from the oldest read message until there are none, one read at a time', async () => {
    const f = setup(70);
    f.cache.open('t1', 'v1'); await flush();
    const a = f.cache.loadOlder('t1'), b = f.cache.loadOlder('t1');
    expect(f.cache.info('t1').loadingOlder).toBe(true);
    await Promise.all([a, b]);
    expect(f.readers.readOlder).toHaveBeenCalledTimes(1);
    expect(f.readers.readOlder).toHaveBeenLastCalledWith('t1', { sentAt: msg(41).sent_at, createdAt: msg(41).created_at, id: 'm041' });
    expect(f.cache.info('t1')).toMatchObject({ hasOlder: true, oldest: { id: 'm011' }, loadingOlder: false });
    await f.cache.loadOlder('t1');
    expect(f.cache.info('t1')).toMatchObject({ hasOlder: false, oldest: { id: 'm001' } });
    await f.cache.loadOlder('t1');
    expect(f.readers.readOlder).toHaveBeenCalledTimes(2);
  });

  it('a short conversation has nothing older, and clearing drops reads still running', async () => {
    const f = setup(10);
    f.cache.open('t1', 'v1'); await flush();
    expect(f.cache.info('t1')).toMatchObject({ loaded: true, hasOlder: false });
    f.cache.open('t2', 'v1');
    f.cache.clear(); await flush();
    expect(f.cache.info('t2').loaded).toBe(false);
    expect(f.cache.histories().size).toBe(0);
  });
});
