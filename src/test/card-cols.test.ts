import { describe, expect, it } from 'vitest';
import { effectiveCols } from '@/components/estim/v2/card-cols';

describe('effectiveCols', () => {
  it('follows the number of cards when the user has not chosen', () => {
    expect(effectiveCols(null, 1)).toBe(1);
    expect(effectiveCols(null, 2)).toBe(2);
    expect(effectiveCols(null, 7)).toBe(3);
  });
  it('keeps the user choice regardless of the number of cards', () => {
    expect(effectiveCols(2, 1)).toBe(2);
    expect(effectiveCols(1, 9)).toBe(1);
  });
});
