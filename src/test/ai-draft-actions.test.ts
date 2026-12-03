import { describe, expect, it, vi } from 'vitest';
import { createRealStore } from '@/lib/real-store';
import { initialThreads } from '@/data/inbox';

describe('shared real-store AI drafting gate', () => {
  it.each(['setDraft', 'regen', 'retryAi'] as const)('blocks %s after our reply and re-enables it after the customer replies', async action => {
    const store = createRealStore();
    const thread = initialThreads()[0];
    if (!thread) throw new Error('Missing fixture');
    const write = vi.fn(async () => ({ text: 'Nytt AI-svar' }));
    const interpret = vi.fn(async () => null);
    const persist = vi.fn(async () => null);
    store.connect(persist, async () => {});
    store.connectAi({ write, interpret });
    store.actions.update(s => {
      s.threads = [{ ...thread, msgs: [{ from: 'kund', text: 'Fråga', time: '10:00' }, { from: 'vv', text: 'Svar', time: '10:01' }, { from: 'sys', text: 'Intern händelse', time: '10:02' }] }];
      s.drafts[thread.id] = { text: 'Manuell text', v: 'std', ch: 'wa', att: [], edited: true };
    });
    const run = () => {
      if (action === 'setDraft') store.actions.setDraft(thread.id, 'kort');
      else if (action === 'regen') store.actions.regen(thread.id);
      else store.retryAi(thread.id);
    };
    run();
    await store.flush();
    expect(write).not.toHaveBeenCalled();
    expect(interpret).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(store.getSnapshot().drafts[thread.id]?.text).toBe('Manuell text');
    store.actions.update(s => {
      const t = s.threads[0];
      if (t) t.msgs.push({ from: 'kund', text: 'Ny fråga', time: '10:03' });
    });
    run();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(store.getSnapshot().drafts[thread.id]?.text).toBe('Nytt AI-svar'));
  });
  it('blocks retry without a quote before interpretation can start', () => {
    const store = createRealStore();
    const t = initialThreads()[0];
    if (!t) throw new Error('Missing fixture');
    const interpret = vi.fn(async () => null);
    const write = vi.fn(async () => null);
    store.connectAi({ interpret, write });
    store.actions.update(s => { s.threads = [{ ...t, q: null, msgs: [{ from: 'ai', text: 'Svar', time: '10:00' }] }]; });
    store.retryAi(t.id);
    expect(interpret).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});