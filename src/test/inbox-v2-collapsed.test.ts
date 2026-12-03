import { describe, expect, it } from 'vitest';
import { collapsedCount } from '@/components/estim/v2/inbox-v2';
import { nextDraftCompact, visibleRecent } from '@/lib/inbox-thread-view';

const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ from: i % 2 ? 'ai' : 'kund' } as const));

describe('collapsedCount', () => {
  it('shows the last 20 messages on desktop', () => {
    expect(collapsedCount(msgs(30), 30, visibleRecent(false))).toBe(10);
    expect(collapsedCount(msgs(20), 20, visibleRecent(false))).toBe(0);
  });
  it('shows the last 10 messages on mobile', () => {
    expect(collapsedCount(msgs(30), 30, visibleRecent(true))).toBe(20);
    expect(collapsedCount(msgs(10), 10, visibleRecent(true))).toBe(0);
  });
  it('messages arriving after opening stay visible', () => {
    expect(collapsedCount(msgs(14), 12, visibleRecent(true))).toBe(2);
  });
});

describe('nextDraftCompact', () => {
  const vh = 1000;
  it('stays open while the draft is just out of view', () => {
    expect(nextDraftCompact(false, 200, vh)).toBe(false);
  });
  it('folds only after scrolling well past the draft', () => {
    expect(nextDraftCompact(false, 401, vh)).toBe(true);
  });
  it('stays compact until the draft is back in view', () => {
    expect(nextDraftCompact(true, 100, vh)).toBe(true);
    expect(nextDraftCompact(true, 0, vh)).toBe(false);
  });
});
