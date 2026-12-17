import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  DECLINE_ALL_FACTS, DECLINE_ALL_LINE, declineFact, declineTold, declinedItemsLine, declinedItemsLineOnce, declinedState, mergeDecline, parseDecline, withoutDeclined,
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

const fx = vi.hoisted(() => ({ resolve: vi.fn(), parts: {} as Record<string, string[]>, interpretation: null as unknown, rpc: vi.fn(async (_fn: string, _args: unknown) => ({ error: null })) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: fx.interpretation ? { interpretation: fx.interpretation } : null, error: null }) }) }) }), rpc: (fn: string, args: unknown) => fx.rpc(fn, args) } }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', mutate: vi.fn(), realStore: { resolvePriceGap: fx.resolve },
  data: { company: { hourly_rate_ex_vat: 650 }, moments: [], features: { on: [], parts: fx.parts, testCompany: true, testCompanies: true } },
}) }));
import { PriceGapBox } from '@/components/estim/price-gap-box';

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.parts = {}; fx.interpretation = null; });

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

describe('the switch "AI skriver svaret" (LOOK_FIXES part price_box_switch, plan item 18)', () => {
  const names = ['Byte av elcentral'];
  it('is on at start: short button names, and the reply is written', async () => {
    fx.parts = { LOOK_FIXES: ['price_box_switch'], PRICE_GAP_DECLINE: ['email'] };
    fx.resolve.mockResolvedValue(undefined);
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="email" />);
    expect((view.getByRole('switch') as HTMLInputElement).checked).toBe(true);
    expect(view.getByText('Inget skickas förrän du godkänner.')).toBeDefined();
    expect(view.getByRole('button', { name: 'Tacka nej till förfrågan' })).toBeDefined();
    fireEvent.change(view.getByLabelText(/Arbete/), { target: { value: '8' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara pris' }));
    await waitFor(() => expect(fx.resolve).toHaveBeenCalledWith('t1', expect.any(Function), undefined, true));
  });
  it('off: only the price or the no is saved, and no reply is asked for', async () => {
    fx.parts = { LOOK_FIXES: ['price_box_switch'], PRICE_GAP_DECLINE: ['email'] };
    fx.resolve.mockResolvedValue(undefined);
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="email" />);
    fireEvent.click(view.getByRole('switch'));
    fireEvent.change(view.getByLabelText(/Arbete/), { target: { value: '8' } });
    fireEvent.click(view.getByRole('button', { name: 'Spara pris' }));
    await waitFor(() => expect(fx.resolve).toHaveBeenLastCalledWith('t1', expect.any(Function), undefined, false));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(view.getByRole('button', { name: 'Tacka nej till förfrågan' }));
    await waitFor(() => expect(fx.resolve).toHaveBeenLastCalledWith('t1', expect.any(Function), { items: names, all: true }, false));
    expect(confirm.mock.calls[0]?.[0]).toContain('du skriver svaret själv');
    confirm.mockRestore();
  });
  it('is not shown while the part is off', () => {
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="email" />);
    expect(view.queryByRole('switch')).toBeNull();
    expect(view.getByRole('button', { name: 'Spara pris och skriv svar' })).toBeDefined();
  });
});

describe('the texts and buttons of the price box (LOOK_FIXES part price_box_text)', () => {
  const names = ['Byte av elcentral', 'Golvvärme i badrum'];
  const tickAll = (view: ReturnType<typeof render>) => { for (const box of view.getAllByLabelText('Vi gör inte detta')) fireEvent.click(box); };

  it('names the material field without the VAT note, which stands in the row under it', () => {
    fx.parts = { LOOK_FIXES: ['price_box_text'], PRICE_GAP_DECLINE: ['email'] };
    const view = render(<PriceGapBox threadId="t1" names={['Byte av elcentral']} busy={false} channel="email" />);
    expect(view.getByLabelText('Material (kr per st)')).toBeDefined();
    expect(view.getByText('Ange timmar eller material. Priser exkl. moms.')).toBeDefined();
    expect(view.getByText(/Ange pris så sparas arbetet i er prislista och AI:n räknar offerten\. Kryssa i "Vi gör inte detta" om ni inte utför arbetet\./)).toBeDefined();
  });

  it('keeps today\'s field name and text while the part is off', () => {
    fx.parts = { PRICE_GAP_DECLINE: ['email'] };
    const view = render(<PriceGapBox threadId="t1" names={['Byte av elcentral']} busy={false} channel="email" />);
    expect(view.getByLabelText('Material (kr per st, exkl. moms)')).toBeDefined();
    expect(view.getByText('Ange timmar eller material.')).toBeDefined();
  });

  it('offers one button, "Tacka nej till detta arbete", when everything is ticked but the job holds more', async () => {
    fx.parts = { LOOK_FIXES: ['price_box_text'], PRICE_GAP_DECLINE: ['email'] };
    fx.interpretation = { items: [...names, 'Byte av vägguttag'].map(moment_name => ({ moment_name })) };
    fx.resolve.mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="email" />);
    tickAll(view);
    const button = await view.findByRole('button', { name: 'Tacka nej till detta arbete' });
    expect(view.queryByRole('button', { name: 'Tacka nej till förfrågan' })).toBeNull();
    expect(view.queryByRole('button', { name: /Spara|Skriv svar/ })).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(fx.resolve).toHaveBeenLastCalledWith('t1', expect.any(Function), { items: names, all: false }));
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('offers one button, "Tacka nej till förfrågan", when the ticked items are the whole job, and asks first', async () => {
    fx.parts = { LOOK_FIXES: ['price_box_text'], PRICE_GAP_DECLINE: ['email'] };
    fx.interpretation = { items: names.map(moment_name => ({ moment_name })) };
    fx.resolve.mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const view = render(<PriceGapBox threadId="t1" names={names} busy={false} channel="email" />);
    tickAll(view);
    const button = await view.findByRole('button', { name: 'Tacka nej till förfrågan' });
    expect(view.queryByRole('button', { name: 'Tacka nej till detta arbete' })).toBeNull();
    fireEvent.click(button);
    expect(fx.resolve).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(button);
    await waitFor(() => expect(fx.resolve).toHaveBeenLastCalledWith('t1', expect.any(Function), { items: names, all: true }));
    confirm.mockRestore();
  });

  it('keeps both buttons while a price is typed, and a no to the request still saves that price', async () => {
    fx.parts = { LOOK_FIXES: ['price_box_text'], PRICE_GAP_DECLINE: ['email'] };
    fx.resolve.mockImplementation(async (_id: string, save: () => Promise<void>) => { await save(); });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const view = render(<PriceGapBox threadId="t1" names={['Byte av elcentral']} busy={false} channel="email" />);
    fireEvent.change(view.getByLabelText(/Arbete/), { target: { value: '8' } });
    expect(view.getByRole('button', { name: 'Spara pris och skriv svar' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Tacka nej till förfrågan' }));
    await waitFor(() => expect(fx.rpc).toHaveBeenCalledWith('estim_import_prices', expect.anything()));
    expect(confirm.mock.calls[0]?.[0]).toContain('Priset du har angett sparas i prislistan.');
    expect(fx.resolve).toHaveBeenLastCalledWith('t1', expect.any(Function), { items: ['Byte av elcentral'], all: true });
    confirm.mockRestore();
  });

  it('saves no price with a no to the request while the part is off', async () => {
    fx.parts = { PRICE_GAP_DECLINE: ['email'] };
    fx.resolve.mockImplementation(async (_id: string, save: () => Promise<void>) => { await save(); });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const view = render(<PriceGapBox threadId="t1" names={['Byte av elcentral']} busy={false} channel="email" />);
    fireEvent.change(view.getByLabelText(/Arbete/), { target: { value: '8' } });
    fireEvent.click(view.getByRole('button', { name: 'Tacka nej till hela förfrågan' }));
    await waitFor(() => expect(fx.resolve).toHaveBeenCalled());
    expect(fx.rpc).not.toHaveBeenCalledWith('estim_import_prices', expect.anything());
    confirm.mockRestore();
  });
});

describe('a no is said once (DECLINE_ONCE, plan item 31)', () => {
  const choice = { items: ['Installation av laddbox 22 kW', 'Golvvärme'], all: false };
  const asked = { from: 'ai', text: 'Vill du ha laddbox på 11 eller 22 kW?' };
  const told = { from: 'vv', text: 'Hej! Laddbox på 22 kW installerar vi tyvärr inte. Resten kan vi hjälpa till med.' };

  it('counts a no only when a sent company message names the item and says no', () => {
    expect(declineTold(choice, [asked])).toEqual([]);
    expect(declineTold(choice, [{ from: 'kund', text: 'Laddboxen gör ni inte, eller?' }])).toEqual([]);
    expect(declineTold(choice, [asked, told])).toEqual(['Installation av laddbox 22 kW']);
    expect(declineTold({ items: ['A'], all: true }, [told])).toEqual([]);
  });

  it('says the no the first time exactly as today', () => {
    expect(declinedItemsLineOnce(choice, [asked])).toBe(declinedItemsLine(choice));
  });

  it('afterwards tells the model to leave it out unless the customer asks, and never when it is solved elsewhere', () => {
    const line = declinedItemsLineOnce(choice, [asked, told]);
    expect(line).toContain('INGÅR INTE: Företaget utför inte följande. Säg kort och vänligt att det inte ingår och prissätt bara resten: Golvvärme.');
    expect(line).toContain('INGÅR INTE (redan sagt till kunden): Installation av laddbox 22 kW. Nämn det inte igen');
    expect(line).toContain('frågar kunden om det i sitt senaste meddelande');
    expect(line).toContain('löst eller ordnat på annat håll, nämn det inte alls');
  });

  it('is empty without declined items or for a declined request', () => {
    expect(declinedItemsLineOnce({ items: [], all: false }, [told])).toBe('');
    expect(declinedItemsLineOnce({ items: ['A'], all: true }, [told])).toBe('');
  });
});
