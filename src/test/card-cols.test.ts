import { describe, expect, it } from 'vitest';
import { nextColsChoice, parseColsChoice } from '@/components/estim/v2/card-cols';

describe('parseColsChoice', () => {
  it('is automatic when nothing (or nothing valid) is stored', () => {
    expect(parseColsChoice(null)).toBe('auto');
    expect(parseColsChoice('auto')).toBe('auto');
    expect(parseColsChoice('4')).toBe('auto');
    expect(parseColsChoice('')).toBe('auto');
  });
  it("keeps a person's fixed 1, 2 or 3", () => {
    expect(parseColsChoice('1')).toBe(1);
    expect(parseColsChoice('2')).toBe(2);
    expect(parseColsChoice('3')).toBe(3);
  });
});

describe('nextColsChoice', () => {
  it('steps Automatiskt → 1 → 2 → 3 → Automatiskt', () => {
    expect(nextColsChoice('auto')).toBe(1);
    expect(nextColsChoice(1)).toBe(2);
    expect(nextColsChoice(2)).toBe(3);
    expect(nextColsChoice(3)).toBe('auto');
  });
});
