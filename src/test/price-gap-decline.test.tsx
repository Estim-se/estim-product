import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  DECLINE_ALL_FACTS, DECLINE_ALL_LINE, declineFact, declinedItemsLine, declinedState, mergeDecline, parseDecline, withoutDeclined,
} from '../../supabase/functions/_shared/price-decline';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';

// Declining work in the price box (PRICE_GAP_DECLINE, parts email and whatsapp): the pure rules shared by
// interpret-request and write-reply, and the box's controls.

describe('parseDecline', () => {
  it('reads declined items and the whole request, without duplicates', () => {
    expect(parseDecline({ declined_items: ['Golvvärme', ' golvvärme ', 'Elcentral'] })).toEqual({ items: ['Golvvärme', 'Elcentral'], all: false });
    expect(parseDecline({ decline_all: true })).toEqual({ items: [], all: true });
    expect(parseDecline({ declined_items: ['A'], decline_all: false })).toEqual({ items: ['A'], all: false });
  });

  it('refuses invalid input and carries nothing when there is no choice', () => {
    for (const bad of [{ declined_items: 'A' }, { declined_items: [7] }, { declined_items: [''] }, { decline_all: 'yes' }, { declined_items: Array(21).fill('A').map((a, i) => a + i) }, { declined_items: ['x'.repeat(201)] }]) {
      expect(parseDecline(bad)).toBeNull();
    }
    expect(parseDecline({})).toBeNull();
    expect(parseDecline({ declined_items: [], decline_all: false })).toBeNull();
    expect(parseDecline(null)).toBeNull();
  });
});

describe('the kept choice', () => {
  it('is read from the interpretation and grows with new choices', () => {
    expect(declinedState(null)).toEqual({ items: [], all: false });
    expect(declinedState({ declined_items: ['A', 3, ''], declined_all: true })).toEqual({ items: ['A'], all: true });
    expect(mergeDecline({ items: ['A'], all: false }, { items: ['a', 'B'], all: false })).toEqual({ items: ['A', 'B'], all: false });
    expect(mergeDecline({ items: [], all: true }, { items: ['B'], all: false })).toEqual({ items: ['B'], all: true });
    expect(mergeDecline({ items: ['A'], all: false }, null)).toEqual({ items: ['A'], all: false });
  });

  it('removes the declined items from the job, or every item when the whole request is declined', () => {
    const items = [{ moment_name: 'Byte av elcentral' }, { moment_name: 'Golvvärme  i badrum' }, { moment_name: 'Byte av vägguttag' }];
    expect(withoutDeclined(items, { items: ['golvvärme i badrum'], all: false })).toEqual({
      items: [{ moment_name: 'Byte av elcentral' }, { moment_name: 'Byte av vägguttag' }], removed: ['Golvvärme  i badrum'],
    });
    expect(withoutDeclined(items, { items: [], all: true }).items).toEqual([]);
  });

  it('words the fact and write-reply\'s lines without any amount', () => {
    expect(declineFact({ items: ['Golvvärme'], all: false })).toBe('Ingår inte (ni gör inte detta): Golvvärme');
    expect(declineFact({ items: [], all: true })).toBe('Förfrågan avböjd: svaret tackar nej, utan pris eller offert');
    expect(declineFact({ items: [], all: false })).toBeNull();
    expect(declinedItemsLine({ items: ['Golvvärme', 'Elcentral'], all: false })).toBe('INGÅR INTE: Företaget utför inte följande. Säg kort och vänligt att det inte ingår och prissätt bara resten: Golvvärme, Elcentral.');
    expect(declinedItemsLine({ items: ['A'], all: true })).toBe('');
    for (const line of [DECLINE_ALL_LINE, DECLINE_ALL_FACTS]) expect(line).not.toMatch(/\d|\bkr\b/);
    expect(DECLINE_ALL_LINE).toMatch(/annat arbete/);
    expect(DECLINE_ALL_LINE).toMatch(/Ställ inga andra frågor/);
  });

  it('is a test-mode flag for email and WhatsApp', () => {
    expect(FEATURE_FLAGS.PRICE_GAP_DECLINE.parts).toEqual(['email', 'whatsapp']);
  });
});

const fx = vi.hoisted(() => ({ resolve: vi.fn(), parts: {} as Record<string, string[]> }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }), rpc: vi.fn(async () => ({ error: null })) } }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', mutate: vi.fn(), realStore: { resolvePriceGap: fx.resolve },
  data: { company: { hourly_rate_ex_vat: 650 }, moments: [], features: { on: [], parts: fx.parts, testCompany: true, testCompanies: true } },
}) }));
import { PriceGapBox } from '@/components/estim/price-gap-box';

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.parts = {}; });

describe('the price box with PRICE_GAP_DECLINE', () => {
  const names = ['Byte av elcentral', 'Golvvärme i badrum'];

  it('shows no decline controls while the flag is off for the channel', () => {
    fx.parts = { PRICE_GAP_DECLINE: ['whatsapp'] };
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="email" />);
    expect(view.queryByText('Vi gör inte detta')).toBeNull();
    expect(view.queryByText('Tacka nej till hela förfrågan')).toBeNull();
  });

  it('prices the rest and sends the declined item with the rerun', async () => {
    fx.parts = { PRICE_GAP_DECLINE: ['email'] };
    fx.resolve.mockImplementation(async (_id: string, save: () => Promise<void>) => { await save(); });
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="email" />);
    fireEvent.click(view.getAllByLabelText('Vi gör inte detta')[1]!);
    expect(view.getByText('Ingår inte. Svaret säger att ni inte gör detta.')).toBeDefined();
    const submit = view.getByRole('button', { name: 'Spara pris och skriv svar' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(view.getAllByLabelText(/Arbete/)[0]!, { target: { value: '8' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(fx.resolve).toHaveBeenCalledWith('t1', expect.any(Function), { items: ['Golvvärme i badrum'], all: false }));
  });

  it('writes the reply when every missing item is declined, and declines the whole request after a confirmation', async () => {
    fx.parts = { PRICE_GAP_DECLINE: ['whatsapp'] };
    fx.resolve.mockResolvedValue(undefined);
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="wa" />);
    for (const box of view.getAllByLabelText('Vi gör inte detta')) fireEvent.click(box);
    fireEvent.click(view.getByRole('button', { name: 'Skriv svar' }));
    await waitFor(() => expect(fx.resolve).toHaveBeenLastCalledWith('t1', expect.any(Function), { items: names, all: false }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(view.getByRole('button', { name: 'Tacka nej till hela förfrågan' }));
    await waitFor(() => expect(fx.resolve).toHaveBeenLastCalledWith('t1', expect.any(Function), { items: names, all: true }));
    expect(confirm.mock.calls[0]?.[0]).toContain('Inget skickas förrän du godkänner svaret');
    confirm.mockRestore();
  });
});
