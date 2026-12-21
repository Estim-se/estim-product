// Price box (flag PRICE_GAP_BOX): the browser rules in src/lib/price-gap.ts, the server's channel list, the store's
// save-then-rerun step and where the box replaces the empty draft. Flag off must leave the reply box as it is.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import { initialThreads } from '@/data/inbox';
import {
  amount, commonRole, fieldValue, inactiveMatch, priceGapNames, priceGapPayload, priceGapReady, priceGapRows, priceGapVisible, unitPricePreview,
  reactivateMoment, withoutPriceGap,
} from '@/lib/price-gap';
import { priceGapChannelList } from '@/lib/price-gap-flag.server';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  rpc: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: fx.data, realStore: fx.store, mutate: (...args: unknown[]) => fx.mutate(...args) }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: (...args: unknown[]) => fx.rpc(...args),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { interpretation: { items: [{ moment_name: 'Byte av elcentral', quantity: 1, unit: 'st' }] } }, error: null }) }) }) }),
  },
}));
import { Composer } from '@/components/estim/composer';
import { requestPriceGapFocus } from '@/components/estim/price-gap-focus';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); window.history.replaceState({}, '', '/'); fx.rpc.mockReset(); fx.mutate.mockReset(); fx.data = null; fx.store = null; });

const gapDraft = { text: '', edited: false, warn: ['Pris saknas: Byte av elcentral'] };

describe('price box rules', () => {
  it('reports the channels of PRICE_GAP_BOX and none when it is unset', () => {
    expect(priceGapChannelList({})).toEqual([]);
    expect(priceGapChannelList({ PRICE_GAP_BOX: '' })).toEqual([]);
    expect(priceGapChannelList({ PRICE_GAP_BOX: '1' })).toEqual([]);
    expect(priceGapChannelList({ PRICE_GAP_BOX: 'email' })).toEqual(['email']);
    expect(priceGapChannelList({ PRICE_GAP_BOX: 'whatsapp, email' })).toEqual(['email', 'whatsapp']);
  });

  it('reads the item names from the saved warnings and leaves other warnings alone', () => {
    const warn = ['Pris saknas: Byte av elcentral', 'Kontrollera adressen', 'Pris saknas: Dragning av kabel', 'Pris saknas: Byte av elcentral', 'Pris saknas: '];
    expect(priceGapNames(warn)).toEqual(['Byte av elcentral', 'Dragning av kabel']);
    expect(withoutPriceGap(warn)).toEqual(['Kontrollera adressen']);
    expect(priceGapNames(undefined)).toEqual([]);
  });

  it('shows only for a covered channel and the empty, untouched draft', () => {
    expect(priceGapVisible(['email'], 'email', gapDraft)).toEqual(['Byte av elcentral']);
    expect(priceGapVisible(['whatsapp'], 'wa', gapDraft)).toEqual(['Byte av elcentral']);
    // Flag off, or the channel not listed: nothing.
    expect(priceGapVisible([], 'email', gapDraft)).toEqual([]);
    expect(priceGapVisible(undefined, 'email', gapDraft)).toEqual([]);
    expect(priceGapVisible(['email'], 'wa', gapDraft)).toEqual([]);
    expect(priceGapVisible(['email', 'whatsapp'], 'sms', gapDraft)).toEqual([]);
    // A text, a person's edit or a hand-started message: nothing.
    expect(priceGapVisible(['email'], 'email', { ...gapDraft, text: 'Hej' })).toEqual([]);
    expect(priceGapVisible(['email'], 'email', { ...gapDraft, edited: true })).toEqual([]);
    expect(priceGapVisible(['email'], 'email', { ...gapDraft, manual: true })).toEqual([]);
    expect(priceGapVisible(['email'], 'email', { text: '', warn: ['Kontrollera adressen'] })).toEqual([]);
    expect(priceGapVisible(['email'], 'email', undefined)).toEqual([]);
  });

  it('takes the unit from the interpreted item with the same name, else st, with ROT ticked', () => {
    const interpretation = { items: [{ moment_name: ' dragning  av KABEL ', quantity: 12, unit: 'm' }, { moment_id: 'x', moment_name: 'Byte av elcentral', unit: 'h' }] };
    expect(priceGapRows(['Dragning av kabel', 'Byte av elcentral'], interpretation)).toEqual([
      { name: 'Dragning av kabel', unit: 'm', hours: '', material: '', rot: true },
      { name: 'Byte av elcentral', unit: 'st', hours: '', material: '', rot: true },
    ]);
  });

  it('previews hours x hourly rate + material and needs a value above 0 in every row', () => {
    expect(amount('1,5')).toBe(1.5);
    expect(amount('1 200')).toBe(1200);
    expect(amount('-3')).toBe(0);
    expect(amount('abc')).toBe(0);
    expect(unitPricePreview('2', '300', 650)).toBe(1600);
    expect(unitPricePreview('1,5', '', 600)).toBe(900);
    expect(unitPricePreview('', '250', 0)).toBe(250);
    const row = { name: 'A', unit: 'st', hours: '', material: '', rot: true };
    expect(priceGapReady([])).toBe(false);
    expect(priceGapReady([row])).toBe(false);
    expect(priceGapReady([{ ...row, hours: '0' }])).toBe(false);
    expect(priceGapReady([{ ...row, hours: '1' }, row])).toBe(false);
    expect(priceGapReady([{ ...row, hours: '1' }, { ...row, material: '50' }])).toBe(true);
  });

  it('picks the role most active items carry and none without active items', () => {
    expect(commonRole([])).toBeNull();
    expect(commonRole(undefined)).toBeNull();
    expect(commonRole([{ role: 'målare', active: false }])).toBeNull();
    expect(commonRole([{ role: 'elektriker', active: true }, { role: 'målare', active: true }, { role: 'målare', active: true }, { role: 'snickare', active: false }])).toBe('målare');
    expect(commonRole([{ role: 'elektriker', active: true }, { role: 'målare', active: true }])).toBe('elektriker');
  });

  it('builds new price-list items with a one-item source list and no role key when the role is unknown', () => {
    const rows = [{ name: ' Byte av elcentral ', unit: 'st', hours: '4', material: '2 500', rot: false }];
    expect(priceGapPayload(rows, 't1', '2026-12-11', null)).toEqual({
      moments: [{ name: 'Byte av elcentral', unit: 'st', hours_per_unit: 4, material_per_unit_ex_vat: 2500, rot_eligible: false, source: [{ kind: 'utkast', thread_id: 't1', date: '2026-12-11' }] }],
      hourly_rate: null,
      files: [],
    });
    const withRole = priceGapPayload(rows, 't1', '2026-12-11', 'målare').moments[0];
    expect(withRole).toMatchObject({ role: 'målare' });
    expect(withRole).not.toHaveProperty('id');
  });

  it('offers the most recently changed switched-off item with the same name, and none when an active one has it', () => {
    const old = { id: 'a', name: 'byte  av ELCENTRAL', unit: 'st', role: 'målare', active: false, hours_per_unit: 3, material_per_unit_ex_vat: 1200, rot_eligible: false, updated_at: '2026-01-01T00:00:00Z' };
    const newer = { ...old, id: 'b', name: 'Byte av elcentral', hours_per_unit: 4.5, updated_at: '2026-06-01T00:00:00Z' };
    expect(inactiveMatch('Byte av elcentral', [])).toBeNull();
    expect(inactiveMatch('Byte av elcentral', [{ ...old, name: 'Annat' }])).toBeNull();
    expect(inactiveMatch('Byte av elcentral', [old])).toEqual({ id: 'a', name: 'byte  av ELCENTRAL', unit: 'st', role: 'målare', hours: 3, material: 1200, rot: false, others: 0 });
    expect(inactiveMatch('Byte av elcentral', [old, newer])).toMatchObject({ id: 'b', hours: 4.5, others: 1 });
    expect(inactiveMatch('Byte av elcentral', [old, { ...newer, active: true }])).toBeNull();
    expect(fieldValue(4.5)).toBe('4,5');
    expect(fieldValue(0)).toBe('');
  });

  it('switches the item on with the typed values in one update, keeping its name, unit and role', () => {
    const off = { id: 'b', name: 'Byte av elcentral', unit: 'st', role: 'målare', hours: 4.5, material: 1200, rot: false, others: 0 };
    const row = { name: 'Byte av elcentral', unit: 'm', hours: '5', material: '1 500', rot: true };
    expect(reactivateMoment(row, off, 'elektriker')).toEqual({ id: 'b', name: 'Byte av elcentral', unit: 'st', hours_per_unit: 5, material_per_unit_ex_vat: 1500, role: 'målare', rot_eligible: true, active: true });
    expect(reactivateMoment(row, { ...off, role: '' }, null).role).toBe('elektriker');
  });
});

describe('resolvePriceGap', () => {
  function setup() {
    const store = createRealStore();
    const reload = vi.fn(async () => {});
    store.connect(vi.fn(async () => null), reload);
    const ai = { interpret: vi.fn(async () => null), write: vi.fn(async () => null) };
    store.connectAi(ai);
    const t = initialThreads()[0];
    if (!t) throw new Error('Missing fixture');
    store.actions.update(s => {
      s.threads = [{ ...t, ch: 'email', q: null, msgs: [{ from: 'kund', text: 'Vad kostar det?', time: '10:00' }] }];
      s.drafts[t.id] = { v: 'std', ch: 'email', att: [], ...gapDraft };
    });
    return { store, reload, ai, id: t.id };
  }

  it('saves, reads the workspace again and then reruns interpretation and reply', async () => {
    const { store, reload, ai, id } = setup();
    const order: string[] = [];
    reload.mockImplementation(async () => { order.push('reload'); });
    ai.interpret.mockImplementation(async () => { order.push('interpret'); return null; });
    ai.write.mockImplementation(async () => { order.push('write'); return null; });
    await store.resolvePriceGap(id, async () => { order.push('save'); expect(store.getSnapshot().drafts[id]?.busy).toBe(true); });
    expect(order.slice(0, 4)).toEqual(['save', 'reload', 'interpret', 'write']);
    expect(ai.write).toHaveBeenCalledWith(id, 'std', 'email');
    expect(store.getSnapshot().drafts[id]?.busy).toBeFalsy();
  });

  it('with the reply switched off it saves and interprets, writes no reply and leaves an empty draft for the person', async () => {
    const { store, ai, id } = setup();
    await store.resolvePriceGap(id, async () => {}, undefined, false);
    expect(ai.interpret).toHaveBeenCalledTimes(1);
    expect(ai.write).not.toHaveBeenCalled();
    const d = store.getSnapshot().drafts[id];
    expect(d).toMatchObject({ text: '', edited: true, manual: true, warn: [] });
    expect(d?.busy).toBeFalsy();
    expect(priceGapVisible(['email'], 'email', d)).toEqual([]);
    expect(store.getSnapshot().threads[0]?.status).toBe('svar');
  });

  it('reruns nothing and clears busy when the save fails', async () => {
    const { store, ai, id } = setup();
    await expect(store.resolvePriceGap(id, async () => { throw new Error('save'); })).rejects.toThrow('save');
    expect(ai.interpret).not.toHaveBeenCalled();
    expect(ai.write).not.toHaveBeenCalled();
    expect(store.getSnapshot().drafts[id]?.busy).toBeFalsy();
  });
});

describe('Composer price box', () => {
  function mount(channels: string[] | undefined, moments: Record<string, unknown>[] = [], warn: string[] = gapDraft.warn, parts?: Record<string, string[]>) {
    const store = createRealStore();
    store.connect(vi.fn(async () => null), async () => {});
    const ai = { interpret: vi.fn(async () => null), write: vi.fn(async () => null) };
    store.connectAi(ai);
    fx.store = store;
    fx.data = { ...(channels ? { priceGapChannels: channels } : {}), company: { hourly_rate_ex_vat: 600 }, moments, drafts: [], ...(parts ? { features: { on: [], parts, testCompany: true, testCompanies: true } } : {}) };
    const t = initialThreads()[0];
    if (!t) throw new Error('Missing fixture');
    store.actions.update(s => {
      s.threads = [{ ...t, ch: 'email', q: null, msgs: [{ from: 'kund', text: 'Vad kostar det?', time: '10:00' }] }];
      s.drafts[t.id] = { v: 'std', ch: 'email', att: [], ...gapDraft, warn, review: true };
    });
    function Live() {
      const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
      const thread = state.threads[0];
      return thread ? <Composer thread={thread} /> : null;
    }
    render(<Live />);
    return { ai, id: t.id };
  }

  it('focuses the first price input once from a price-notice link without saving or generating', () => {
    const id = initialThreads()[0]!.id;
    window.history.replaceState({}, '', '/inkorg');
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    requestPriceGapFocus(id);
    const { ai } = mount(['email'], [], ['Pris saknas: Byte av elcentral', 'Pris saknas: Dragning av kabel']);
    act(() => { while (frames.length) frames.shift()!(0); });
    const first = screen.getAllByLabelText(/Arbete/)[0]!;
    expect(document.activeElement).toBe(first);
    const other = screen.getAllByLabelText(/Material/)[1]!;
    other.focus();
    act(() => { while (frames.length) frames.shift()!(0); });
    expect(document.activeElement).toBe(other);
    expect(fx.rpc).not.toHaveBeenCalled();
    expect(ai.interpret).not.toHaveBeenCalled();
    expect(ai.write).not.toHaveBeenCalled();
  });

  // PRICE_BEFORE_NEW_JOB: the reply's own controls (attach, AI-förslag, channel, Skicka) wait while a price is asked for.
  it('locks the bottom row while the price box is shown and the flag covers the channel', () => {
    mount(['email'], [], gapDraft.warn, { PRICE_BEFORE_NEW_JOB: ['email'] });
    expect(screen.getByRole('form', { name: 'Pris saknas' })).toBeTruthy();
    const foot = document.querySelector('.cmp-f');
    expect(foot?.classList.contains('cmp-f-waits')).toBe(true);
    expect(foot?.hasAttribute('inert')).toBe(true);
    expect(foot?.getAttribute('aria-disabled')).toBe('true');
  });

  it('leaves the bottom row alone with the flag off, on another channel, or when no price is asked for', () => {
    mount(['email']);
    expect(document.querySelector('.cmp-f')?.classList.contains('cmp-f-waits')).toBe(false);
    expect(document.querySelector('.cmp-f')?.hasAttribute('inert')).toBe(false);
    cleanup();
    mount(['email'], [], gapDraft.warn, { PRICE_BEFORE_NEW_JOB: ['whatsapp'] });
    expect(document.querySelector('.cmp-f')?.classList.contains('cmp-f-waits')).toBe(false);
    cleanup();
    mount(['email'], [], ['Kontrollera adressen'], { PRICE_BEFORE_NEW_JOB: ['email'] });
    expect(screen.queryByRole('form', { name: 'Pris saknas' })).toBeNull();
    expect(document.querySelector('.cmp-f')?.classList.contains('cmp-f-waits')).toBe(false);
  });

  it('keeps the reply box, Försök igen and the warning when the flag is off', () => {
    mount(undefined);
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Försök igen' })).toBeTruthy();
    expect(screen.getByText(/Pris saknas: Byte av elcentral/)).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Pris saknas' })).toBeNull();
  });

  it('shows the box instead, saves through estim_import_prices and reruns the request', async () => {
    fx.rpc.mockResolvedValue({ data: 1, error: null });
    const { ai, id } = mount(['email']);
    expect(screen.getByRole('form', { name: 'Pris saknas' })).toBeTruthy();
    expect(screen.queryByLabelText('AI-förslag till svar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Försök igen' })).toBeNull();
    expect(screen.queryByText(/Se över utkastet/)).toBeNull();
    const save = screen.getByRole('button', { name: 'Spara pris och skriv svar' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Arbete/), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(/Material/), { target: { value: '300' } });
    expect(screen.getByText('1 500 kr')).toBeTruthy();
    expect(save.disabled).toBe(false);
    await act(async () => { fireEvent.click(save); });
    await vi.waitFor(() => expect(ai.write).toHaveBeenCalled());
    expect(fx.rpc).toHaveBeenCalledTimes(1);
    const [name, args] = fx.rpc.mock.calls[0] as [string, { payload: { moments: Record<string, unknown>[]; hourly_rate: unknown; files: unknown[] } }];
    expect(name).toBe('estim_import_prices');
    expect(args.payload.hourly_rate).toBeNull();
    expect(args.payload.files).toEqual([]);
    expect(args.payload.moments).toHaveLength(1);
    const moment = args.payload.moments[0]!;
    expect(moment).toMatchObject({ name: 'Byte av elcentral', unit: 'st', hours_per_unit: 2, material_per_unit_ex_vat: 300, rot_eligible: true });
    expect(moment).not.toHaveProperty('role');
    expect(moment['source']).toEqual([{ kind: 'utkast', thread_id: id, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);
    expect(ai.interpret).toHaveBeenCalledWith(id);
  });

  it('keeps the box with an error and reruns nothing when the save is refused', async () => {
    fx.rpc.mockResolvedValue({ data: null, error: { message: 'Invalid moment' } });
    const { ai } = mount(['email']);
    fireEvent.change(screen.getByLabelText(/Arbete/), { target: { value: '2' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    expect((await screen.findByRole('alert')).textContent).toContain('Kunde inte spara priset');
    expect(ai.interpret).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/Arbete/) as HTMLInputElement).value).toBe('2');
  });

  const offItem = { id: '11111111-1111-4111-8111-111111111111', name: 'Byte av elcentral', unit: 'st', role: 'elektriker', active: false, hours_per_unit: 4, material_per_unit_ex_vat: 2500, rot_eligible: true, updated_at: '2026-06-01T00:00:00Z' };

  it('says the item is switched off, fills in its values and switches it on with changed values in one save', async () => {
    fx.mutate.mockResolvedValue({ id: null });
    const { ai } = mount(['email'], [offItem]);
    expect(screen.getByText(/finns i prislistan men är avstängt/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Slå på' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(/Arbete/) as HTMLInputElement).value).toBe('4');
    expect((screen.getByLabelText(/Material/) as HTMLInputElement).value).toBe('2500');
    fireEvent.change(screen.getByLabelText(/Arbete/), { target: { value: '5' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    await vi.waitFor(() => expect(ai.write).toHaveBeenCalled());
    expect(fx.mutate).toHaveBeenCalledTimes(1);
    expect(fx.mutate).toHaveBeenCalledWith({ kind: 'moment', moment: { id: offItem.id, name: 'Byte av elcentral', unit: 'st', hours_per_unit: 5, material_per_unit_ex_vat: 2500, role: 'elektriker', rot_eligible: true, active: true } });
    expect(fx.rpc).not.toHaveBeenCalled();
  });

  it('adds a new item and leaves the switched-off one alone when "Lägg till som nytt" is chosen', async () => {
    fx.rpc.mockResolvedValue({ data: 1, error: null });
    const { ai } = mount(['email'], [offItem]);
    fireEvent.click(screen.getByRole('radio', { name: 'Lägg till som nytt' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    await vi.waitFor(() => expect(ai.write).toHaveBeenCalled());
    expect(fx.mutate).not.toHaveBeenCalled();
    const [, args] = fx.rpc.mock.calls[0] as [string, { payload: { moments: Record<string, unknown>[] } }];
    expect(args.payload.moments).toHaveLength(1);
    expect(args.payload.moments[0]).not.toHaveProperty('id');
  });

  it('reruns nothing and says so when switching on fails; nothing new was added', async () => {
    fx.mutate.mockRejectedValue(new Error('nope'));
    const { ai } = mount(['email'], [offItem], ['Pris saknas: Byte av elcentral', 'Pris saknas: Dragning av kabel']);
    fireEvent.change(screen.getAllByLabelText(/Arbete/)[1]!, { target: { value: '1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    expect((await screen.findByRole('alert')).textContent).toContain('Kunde inte spara priset');
    expect(fx.rpc).not.toHaveBeenCalled();
    expect(ai.interpret).not.toHaveBeenCalled();
  });

  it('asks to save again when the new items fail after one was switched on, and the retry adds nothing twice', async () => {
    fx.mutate.mockResolvedValue({ id: null });
    fx.rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } }).mockResolvedValue({ data: 1, error: null });
    const { ai } = mount(['email'], [offItem], ['Pris saknas: Byte av elcentral', 'Pris saknas: Dragning av kabel']);
    fireEvent.change(screen.getAllByLabelText(/Arbete/)[1]!, { target: { value: '1' } });
    const save = screen.getByRole('button', { name: 'Spara pris och skriv svar' });
    await act(async () => { fireEvent.click(save); });
    expect((await screen.findByRole('alert')).textContent).toContain('Allt sparades inte');
    expect(ai.interpret).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara pris och skriv svar' })); });
    await vi.waitFor(() => expect(ai.write).toHaveBeenCalled());
    // IP-H: the switched-on item is not updated again on the retry (this box remembers it); the new item was sent
    // alone both times, because the first import failed.
    expect(fx.mutate.mock.calls.map(c => (c[0] as { moment: { id: string } }).moment.id)).toEqual([offItem.id]);
    const sent = fx.rpc.mock.calls.map(c => (c[1] as { payload: { moments: { name: string }[] } }).payload.moments.map(m => m.name));
    expect(sent).toEqual([['Dragning av kabel'], ['Dragning av kabel']]);
  });
});
