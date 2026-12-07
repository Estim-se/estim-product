import { describe, expect, it } from 'vitest';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';

describe('AI drafting answers only the latest customer message', () => {
  it('allows a customer message after our reply', () => {
    expect(canUseAiDraft([{ from: 'vv' }, { from: 'kund' }])).toBe(true);
  });
  it.each(['vv', 'ai'])('blocks our latest %s reply', from => {
    expect(canUseAiDraft([{ from: 'kund' }, { from }])).toBe(false);
  });
  it('ignores system notices after the customer', () => {
    expect(canUseAiDraft([{ from: 'kund' }, { from: 'sys' }, { from: 'system' }])).toBe(true);
  });
  it('ignores system notices after our reply', () => {
    expect(canUseAiDraft([{ from: 'kund' }, { from: 'vv' }, { from: 'sys' }])).toBe(false);
  });
  it('blocks empty and system-only conversations', () => {
    expect(canUseAiDraft([])).toBe(false);
    expect(canUseAiDraft([{ from: 'sys' }])).toBe(false);
  });
});