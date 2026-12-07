import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import { initialThreads } from '@/data/inbox';

const fx = vi.hoisted(() => ({ store: null as ReturnType<typeof createRealStore> | null }));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: null, realStore: fx.store }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
import { Composer } from '@/components/estim/composer';

afterEach(cleanup);
describe('Composer customer-last AI controls', () => {
  it('hides all AI triggers after our reply, keeps manual writing, and restores AI after a new customer message', async () => {
    const store = createRealStore();
    // The typed draft is saved when the store flushes, which needs a connected writer.
    store.connect(vi.fn(async () => null), async () => {});
    fx.store = store;
    const t = initialThreads()[0];
    if (!t) throw new Error('Missing fixture');
    store.actions.update(s => {
      s.threads = [{ ...t, msgs: [{ from: 'kund', text: 'Fråga', time: '10:00' }, { from: 'vv', text: 'Svar', time: '10:01' }] }];
      s.drafts[t.id] = { text: '', v: 'std', ch: 'email', att: [], edited: false };
    });
    function LiveComposer() {
      const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
      const thread = state.threads[0];
      return thread ? <Composer thread={thread} /> : null;
    }
    render(<LiveComposer />);
    for (const name of ['AI-förslag', 'Kortare', 'Mer formell', 'Försök igen']) expect(screen.queryByRole('button', { name })).toBeNull();
    const editor = screen.getByRole('textbox');
    fireEvent.change(editor, { target: { value: 'Manuellt uppföljningsmeddelande' } });
    expect(store.getSnapshot().drafts[t.id]?.text).toBe('Manuellt uppföljningsmeddelande');
    expect(screen.getByRole('button', { name: 'Godkänn' }).hasAttribute('disabled')).toBe(false);
    act(() => store.actions.update(s => {
      const thread = s.threads[0];
      if (thread) thread.msgs.push({ from: 'kund', text: 'Ny fråga', time: '10:02' }, { from: 'sys', text: 'Intern händelse', time: '10:03' });
      const draft = s.drafts[t.id];
      if (draft) draft.text = '';
    }));
    for (const name of ['AI-förslag', 'Kortare', 'Mer formell', 'Försök igen']) expect(screen.getByRole('button', { name })).toBeTruthy();
    await act(async () => { await store.flush(); });
  });
});