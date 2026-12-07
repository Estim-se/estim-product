import { describe, expect, it, vi } from 'vitest';
import { createThreadHistoryCache, type HistoryReaders } from '@/lib/thread-history-cache';

const msg = (n: number) => ({ id: `m${String(n).padStart(3, '0')}`, thread_id: 't1', sent_at: `2026-12-01T10:${String(n).padStart(2, '0')}:00Z`, created_at: `2026-12-01T10:${String(n).padStart(2, '0')}:00Z` });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
const flush = () => new Promise(r => setTimeout(r, 0));
// A failed read is tried again after this pause here (RETRY_MS, 3 s, in the app).
const RETRY = 10;
const pause = (pauses: number) => new Promise(r => setTimeout(r, RETRY * pauses));

function setup(total = 50, page = 30) {
  let newest = total;
  const readNewest = vi.fn(async () => ({ messages: range(Math.max(1, newest - page + 1), newest) as never, quotes: [], audit: [], hasOlder: newest > page }));
  const readOlder = vi.fn(async (_id: string, before: { id: string }) => {
    const end = Number(before.id.slice(1)) - 1, from = Math.max(1, end - page + 1);
    return { messages: range(from, end) as never, hasOlder: from > 1 };
  });
  const readers: HistoryReaders = { readNewest, readOlder };
  const onChange = vi.fn();
  const cache = createThreadHistoryCache(readers, onChange, RETRY);
  return { cache, readers, readNewest, readOlder, onChange, arrive: (n: number) => { newest += n; } };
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

describe('messages that leave the conversation', () => {
  it('are forgotten once its newest page is read again; the pages read before them stay', async () => {
    const f = setup(60);
    const close = f.cache.open('t1', 'v1'); await flush();
    await f.cache.loadOlder('t1');
    expect(f.cache.histories().get('t1')?.messages).toHaveLength(60);
    // "Flytta till nytt ärende" at message 15: 15..60 belong to another conversation from now on, and the workspace changed.
    f.readNewest.mockResolvedValueOnce({ messages: range(1, 14) as never, quotes: [], audit: [], hasOlder: false });
    f.cache.changed('v2'); await flush();
    expect(f.cache.histories().get('t1')?.messages.map(m => m.id)).toEqual(range(1, 14).map(m => m.id));
    expect(f.cache.info('t1')).toMatchObject({ hasOlder: false, oldest: { id: 'm001' } });
    close();
  });
});

describe('a read that fails', () => {
  it('the newest page is read again after a pause while the conversation is open, and left alone once it is closed', async () => {
    const f = setup();
    f.readNewest.mockRejectedValueOnce(new Error('network'));
    f.cache.open('t1', 'v1'); await flush();
    expect(f.cache.info('t1').loaded).toBe(false);
    await pause(4);
    expect(f.cache.info('t1')).toMatchObject({ loaded: true, hasOlder: true, oldest: { id: 'm021' } });
    expect(f.readNewest).toHaveBeenCalledTimes(2);

    f.readNewest.mockRejectedValue(new Error('network'));
    const close = f.cache.open('t2', 'v1');
    await pause(6);
    close();
    const attempts = f.readNewest.mock.calls.length;
    // The first try and at least one new attempt.
    expect(attempts).toBeGreaterThan(3);
    await pause(6);
    expect(f.readNewest).toHaveBeenCalledTimes(attempts);
    // Opening it again is a new try.
    const again = f.cache.open('t2', 'v1'); await flush();
    expect(f.readNewest).toHaveBeenCalledTimes(attempts + 1);
    again();
    f.cache.clear();
  });

  it('a new attempt that waits does not run once everything is cleared', async () => {
    const f = setup();
    f.readNewest.mockRejectedValue(new Error('network'));
    f.cache.open('t1', 'v1'); await flush();
    const attempts = f.readNewest.mock.calls.length;
    f.cache.clear();
    await pause(6);
    expect(f.readNewest).toHaveBeenCalledTimes(attempts);
  });

  it('the older page is read once more after a pause, however soon the view asks again', async () => {
    const f = setup(70);
    f.cache.open('t1', 'v1'); await flush();
    f.readOlder.mockRejectedValueOnce(new Error('network'));
    await f.cache.loadOlder('t1');
    expect(f.cache.info('t1').loadingOlder).toBe(false);
    // The view asks again as soon as the read ends.
    await f.cache.loadOlder('t1');
    expect(f.readOlder).toHaveBeenCalledTimes(1);
    await pause(4);
    expect(f.readOlder).toHaveBeenCalledTimes(2);
    expect(f.cache.info('t1')).toMatchObject({ hasOlder: true, oldest: { id: 'm011' }, loadingOlder: false });
  });
});
