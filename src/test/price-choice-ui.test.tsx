// Price choice (flag QUOTE_KEEP_EDITS): the browser rules in src/lib/price-choice.ts, the server's channel list, the
// store's choose-then-rerun step, where the box replaces the empty draft and the "Ersätt" button with its popup.
// Flag off must leave the reply box and the quote drawer as they are.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import { initialThreads } from '@/data/inbox';
import {
  priceChoicePayload, priceChoiceReady, priceChoiceRows, priceChoiceVisible, replaceableFor, replaceableLines, withoutPriceChoice,
} from '@/lib/price-choice';
import { quoteKeepEditsChannelList } from '@/lib/quote-keep-edits-flag.server';

const hand = { t: 'Golvvärme (Ej i prislista)', typ: 'arbete', q: 1, u: 'st', p: 900, rot: false };
const list = [{ t: 'Golvvärme', typ: 'arbete', q: 2, u: 'h', p: 500, rot: true }, { t: 'Golvvärme · material', typ: 'material', q: 1, u: 'st', p: 250, rot: false }];
const conflict = { name: 'Golvvärme', hand, list };

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
  interpretation: null as unknown,
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: fx.data, realStore: fx.store, mutate: async () => null }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { interpretation: fx.interpretation }, error: null }) }) }) }) },
}));
import { Composer } from '@/components/estim/composer';
import { PriceReplaceButton } from '@/components/estim/price-choice-box';

afterEach(() => { cleanup(); fx.data = null; fx.store = null; fx.interpretation = null; });

const choiceDraft = { text: '', edited: false, warn: ['Välj pris: Golvvärme'] };

describe('price choice rules', () => {
  it('reports the channels of QUOTE_KEEP_EDITS and none when it is unset', () => {
    expect(quoteKeepEditsChannelList({})).toEqual([]);
    expect(quoteKeepEditsChannelList({ QUOTE_KEEP_EDITS: '1' })).toEqual([]);
    expect(quoteKeepEditsChannelList({ QUOTE_KEEP_EDITS: 'whatsapp, email' })).toEqual(['email', 'whatsapp']);
  });

  it('shows only for a covered channel and the empty, untouched draft', () => {
    expect(priceChoiceVisible(['email'], 'email', choiceDraft)).toEqual(['Golvvärme']);
    expect(priceChoiceVisible(['whatsapp'], 'wa', choiceDraft)).toEqual(['Golvvärme']);
    expect(priceChoiceVisible([], 'email', choiceDraft)).toEqual([]);
    expect(priceChoiceVisible(undefined, 'email', choiceDraft)).toEqual([]);
    expect(priceChoiceVisible(['email'], 'wa', choiceDraft)).toEqual([]);
    expect(priceChoiceVisible(['email', 'whatsapp'], 'sms', choiceDraft)).toEqual([]);
    expect(priceChoiceVisible(['email'], 'email', { ...choiceDraft, text: 'Hej' })).toEqual([]);
    expect(priceChoiceVisible(['email'], 'email', { ...choiceDraft, edited: true })).toEqual([]);
    expect(priceChoiceVisible(['email'], 'email', { ...choiceDraft, manual: true })).toEqual([]);
    expect(priceChoiceVisible(['email'], 'email', { text: '', warn: ['Pris saknas: Golvvärme'] })).toEqual([]);
    expect(withoutPriceChoice(['Välj pris: Golvvärme', 'Kontrollera adressen'])).toEqual(['Kontrollera adressen']);
  });

  it('takes both prices from the saved interpretation and needs a choice for every item', () => {
    const rows = priceChoiceRows(['golvvärme', 'Okänt'], { price_conflicts: [conflict] });
    expect(rows).toEqual([{ name: 'Golvvärme', hand: { quantity: 1, unit: 'st', price: 900, sum: 900 }, list: { hours: 2, rate: 500, material: 250, sum: 1250 } }]);
    expect(priceChoiceReady([], {})).toBe(false);
    expect(priceChoiceReady(rows, {})).toBe(false);
    expect(priceChoiceReady(rows, { Golvvärme: 'list' })).toBe(true);
    expect(priceChoicePayload(rows, { Golvvärme: 'hand' })).toEqual([{ name: 'Golvvärme', use: 'hand' }]);
  });

  it('offers "Ersätt" only on a line kept at the person\'s price, on a covered channel', () => {
    const interpretation = { price_kept: [conflict] };
    const rows = replaceableLines(['email'], 'email', interpretation);
    expect(replaceableFor({ t: 'golvvärme (Ej i prislista)', q: 2, p: 800 }, rows)).toMatchObject({ name: 'Golvvärme', hand: { quantity: 2, price: 800, sum: 1600 }, list: { sum: 1250 } });
    expect(replaceableFor({ t: 'Golvvärme', q: 2, p: 500 }, rows)).toBeNull();
    expect(replaceableLines([], 'email', interpretation).size).toBe(0);
    expect(replaceableLines(['email'], 'wa', interpretation).size).toBe(0);
    expect(replaceableLines(['email'], 'email', { price_conflicts: [conflict] }).size).toBe(0);
  });
});

function setup(draft: Record<string, unknown> = choiceDraft, lastFrom = 'kund') {
  const store = createRealStore();
  const reload = vi.fn(async () => {});
  const write = vi.fn(async (_input: unknown) => null);
  store.connect(write, reload);
  const ai = { interpret: vi.fn(async (..._args: unknown[]) => null as unknown), write: vi.fn(async (..._args: unknown[]) => null as unknown) };
  store.connectAi(ai);
  const t = initialThreads()[0];
  if (!t) throw new Error('Missing fixture');
  store.actions.update(s => {
    s.threads = [{ ...t, ch: 'email', q: null, msgs: [{ from: lastFrom, text: 'Vad kostar det?', time: '10:00' }] }];
    s.drafts[t.id] = { v: 'std', ch: 'email', att: [], text: '', ...draft } as never;
  });
  return { store, reload, write, ai, id: t.id };
}

describe('resolvePriceChoice', () => {
  it('sends the choice with the interpretation, writes the reply and reads the workspace again', async () => {
    const { store, reload, ai, id } = setup();
    const order: string[] = [];
    reload.mockImplementation(async () => { order.push('reload'); });
    ai.interpret.mockImplementation(async () => { order.push('interpret'); expect(store.getSnapshot().drafts[id]?.busy).toBe(true); return null; });
    ai.write.mockImplementation(async () => { order.push('write'); return null; });
    await expect(store.resolvePriceChoice(id, [{ name: 'Golvvärme', use: 'list' }])).resolves.toBe('written');
    expect(order).toEqual(['interpret', 'write', 'reload']);
    expect(ai.interpret).toHaveBeenCalledWith(id, [{ name: 'Golvvärme', use: 'list' }]);
    expect(ai.write).toHaveBeenCalledWith(id, 'std', 'email');
    expect(store.getSnapshot().drafts[id]?.busy).toBeFalsy();
  });

  it('"Ersätt" keeps a draft a person wrote or changed: the quote is updated and no reply is written', async () => {
    for (const draft of [{ text: 'Mitt eget svar', edited: true }, { text: 'Mitt eget svar', manual: true }]) {
      const { store, ai, write, id } = setup(draft);
      await expect(store.resolvePriceChoice(id, [{ name: 'Golvvärme', use: 'list' }], true)).resolves.toBe('kept');
      expect(ai.interpret).toHaveBeenCalledTimes(1);
      expect(ai.write).not.toHaveBeenCalled();
      expect(write).toHaveBeenCalledWith({ kind: 'thread', id, status: 'svar' });
      expect(store.getSnapshot().drafts[id]?.text).toBe('Mitt eget svar');
    }
  });

  it('"Ersätt" rewrites an untouched AI draft, and writes none when the customer did not write last', async () => {
    const untouched = setup({ text: 'AI-svar', edited: false });
    await expect(untouched.store.resolvePriceChoice(untouched.id, [{ name: 'Golvvärme', use: 'list' }], true)).resolves.toBe('written');
    expect(untouched.ai.write).toHaveBeenCalledTimes(1);
    const answered = setup({ text: '', edited: false }, 'vv');
    await expect(answered.store.resolvePriceChoice(answered.id, [{ name: 'Golvvärme', use: 'list' }], true)).resolves.toBe('kept');
    expect(answered.ai.write).not.toHaveBeenCalled();
  });

  it('rejects when a step fails, leaves the conversation usable and clears busy', async () => {
    const { store, ai, write, id } = setup();
    ai.interpret.mockRejectedValue(new Error('down'));
    await expect(store.resolvePriceChoice(id, [{ name: 'Golvvärme', use: 'hand' }])).rejects.toThrow();
    expect(ai.write).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith({ kind: 'thread', id, status: 'svar' });
    expect(store.getSnapshot().drafts[id]?.busy).toBeFalsy();
    expect(store.getSnapshot().threads[0]?.status).toBe('svar');
  });
});

describe('Composer price choice box', () => {
  function mount(channels: string[] | undefined) {
    const made = setup({ ...choiceDraft, review: true });
    fx.store = made.store;
    fx.interpretation = { price_conflicts: [conflict] };
    fx.data = { ...(channels ? { quoteKeepEditsChannels: channels } : {}), company: { hourly_rate_ex_vat: 500 }, moments: [], drafts: [] };
    function Live() {
      const state = useSyncExternalStore(made.store.subscribe, made.store.getSnapshot);
      const thread = state.threads[0];
      return thread ? <Composer thread={thread} /> : null;
    }
    render(<Live />);
    return made;
  }

  it('keeps the reply box, Försök igen and the warning when the flag is off', () => {
    mount(undefined);
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Försök igen' })).toBeTruthy();
    expect(screen.getByText(/Välj pris: Golvvärme/)).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Välj pris' })).toBeNull();
  });

  it('shows both prices in place of the reply box and runs the chosen price', async () => {
    const { ai, id } = mount(['email']);
    expect(screen.getByRole('form', { name: 'Välj pris' })).toBeTruthy();
    expect(screen.queryByLabelText('AI-förslag till svar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Försök igen' })).toBeNull();
    await screen.findByText('1 st x 900 kr');
    expect(screen.getByText('2 tim x 500 kr + material 250 kr')).toBeTruthy();
    expect(screen.getByText('900 kr')).toBeTruthy();
    expect(screen.getByText('1 250 kr')).toBeTruthy();
    const submit = screen.getByRole('button', { name: 'Använd valet och skriv svar' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /Prislistan/ }));
    expect(submit.disabled).toBe(false);
    await act(async () => { fireEvent.click(submit); });
    await waitFor(() => expect(ai.write).toHaveBeenCalled());
    expect(ai.interpret).toHaveBeenCalledWith(id, [{ name: 'Golvvärme', use: 'list' }]);
  });

  it('keeps the box and says so when the step fails', async () => {
    const { ai } = mount(['email']);
    ai.interpret.mockRejectedValue(new Error('down'));
    await screen.findByText('1 st x 900 kr');
    fireEvent.click(screen.getByRole('radio', { name: /Ditt pris/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Använd valet och skriv svar' })); });
    expect((await screen.findByRole('alert')).textContent).toContain('Kunde inte använda valet');
    expect(ai.write).not.toHaveBeenCalled();
  });
});

describe('"Ersätt" on a quote line', () => {
  const row = { name: 'Golvvärme', hand: { quantity: 1, unit: 'st', price: 900, sum: 900 }, list: { hours: 2, rate: 500, material: 250, sum: 1250 } };

  it('confirms with the item and both prices before anything runs, and Avbryt changes nothing', async () => {
    const made = setup({ text: 'AI-svar', edited: false });
    fx.store = made.store;
    const done = vi.fn();
    render(<PriceReplaceButton threadId={made.id} row={row} disabled={false} onDone={done} />);
    const button = screen.getByRole('button', { name: 'Ersätt med prislistans pris: Golvvärme' });
    expect(button.textContent).toBe('Ersätt');
    fireEvent.click(button);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Ersätt priset för Golvvärme?');
    expect(dialog.textContent).toContain('Ditt pris900 kr');
    expect(dialog.textContent).toContain('1 st x 900 kr');
    expect(dialog.textContent).toContain('Prislistans pris1 250 kr');
    expect(dialog.textContent).toContain('2 tim x 500 kr + material 250 kr');
    expect(made.ai.interpret).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Avbryt' }));
    expect(made.ai.interpret).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Ersätt med prislistans pris: Golvvärme' }));
    await screen.findByRole('alertdialog');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ersätt' })); });
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(made.ai.interpret).toHaveBeenCalledWith(made.id, [{ name: 'Golvvärme', use: 'list' }]);
  });

  it('is disabled while the quote has unsaved changes', () => {
    const made = setup();
    fx.store = made.store;
    render(<PriceReplaceButton threadId={made.id} row={row} disabled why="Spara offerten först" onDone={() => {}} />);
    const button = screen.getByRole('button', { name: 'Ersätt med prislistans pris: Golvvärme' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('Spara offerten först');
  });
});
