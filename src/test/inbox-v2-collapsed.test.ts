import { describe, expect, it } from 'vitest';
import { collapsedCount } from '@/components/estim/v2/inbox-v2';

const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ from: i % 2 ? 'ai' : 'kund' } as const));

describe('collapsedCount', () => {
  it('always shows the last three messages', () => {
    expect(collapsedCount(msgs(10), 10)).toBe(7);
  });
  it('hides nothing when there are three or fewer', () => {
    expect(collapsedCount(msgs(3), 3)).toBe(0);
    expect(collapsedCount(msgs(1), 1)).toBe(0);
  });
  it('messages arriving after opening stay visible', () => {
    expect(collapsedCount(msgs(12), 10)).toBe(7);
  });
});
