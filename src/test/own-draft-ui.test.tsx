// Plan item 11 in the composer: with OWN_DRAFT_NO_LABEL a draft a person writes into an empty box shows no
// "Väntar på dig"; with the flag off, and for the AI's own draft, the label is today's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import { initialThreads } from '@/data/inbox';

const fx = vi.hoisted(() => ({ store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null, on: [] as string[] }));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ mode: 'real', data: { drafts: [], threads: [], features: { on: fx.on, parts: {}, testCompany: false, testCompanies: false } }, realStore: fx.store }),
}));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
import { Composer } from '@/components/estim/composer';

afterEach(() => { cleanup(); sessionStorage.clear(); });

function mount(text: string, flag: boolean) {
  const store = createRealStore();
  store.connect(vi.fn(async () => null), async () => {});
  fx.store = store;
  fx.on = flag ? ['OWN_DRAFT_NO_LABEL'] : [];
  const t = initialThreads()[0];
  if (!t) throw new Error('Missing fixture');
  store.actions.update(s => {
    s.threads = [{ ...t, autopilot: false, msgs: [{ from: 'kund', text: 'Fråga', time: '10:00' }] }];
    s.drafts[t.id] = { text, v: 'std', ch: 'email', att: [], edited: false };
  });
  function Live() {
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const thread = state.threads[0];
    return thread ? <Composer thread={thread} /> : null;
  }
  render(<Live />);
  return { store, id: t.id };
}

describe('"Väntar på dig" on a draft', () => {
  it('goes away when a person writes into an empty box (flag on)', () => {
    const { store, id } = mount('', true);
    expect(screen.getByText('Väntar på dig')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hej! Jag ringer dig i morgon.' } });
    expect(store.getSnapshot().drafts[id]?.own).toBe(true);
    expect(screen.queryByText('Väntar på dig')).toBeNull();
  });

  it('stays on the AI\'s draft, also after the person changes it', () => {
    mount('Hej! Här är vårt förslag.', true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hej! Här är vårt förslag, ändrat.' } });
    expect(screen.getByText('Väntar på dig')).toBeTruthy();
  });

  it('stays as today with the flag off', () => {
    mount('', false);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hej!' } });
    expect(screen.getByText('Väntar på dig')).toBeTruthy();
  });
});
