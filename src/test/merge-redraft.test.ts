import { describe, expect, it, vi } from 'vitest';
import { createRealStore } from '@/lib/real-store';
import { initialThreads, type Thread } from '@/data/inbox';
import type { Draft } from '@/lib/estim-store';
import { MERGE_KEPT_EDITED_TOAST, MERGE_REDRAFT_TOAST, mergeRedraft, personWroteDraft } from '@/lib/merge-redraft';

const ai = (text = 'Hej'): Draft => ({ text, v: 'std', ch: 'email', att: [], edited: false });
const customerLast = [{ from: 'vv' }, { from: 'kund' }];

describe('what happens to the kept draft after a merge', () => {
  it("writes a new draft when the customer wrote last and the draft is the AI's own or missing", () => {
    expect(mergeRedraft(customerLast, ai())).toBe('redraft');
    expect(mergeRedraft(customerLast, undefined)).toBe('redraft');
    expect(mergeRedraft(customerLast, { ...ai(''), edited: true })).toBe('redraft');
  });
  it('keeps a draft a person wrote or changed', () => {
    expect(mergeRedraft(customerLast, { ...ai(), edited: true })).toBe('keep-edited');
    expect(mergeRedraft(customerLast, { ...ai('Mitt eget'), manual: true })).toBe('keep-edited');
    expect(personWroteDraft({ ...ai(), edited: true })).toBe(true);
    expect(personWroteDraft(ai())).toBe(false);
  });
  it('does nothing when the company wrote last, the AI is busy, or a quoted thread has no draft', () => {
    expect(mergeRedraft([{ from: 'kund' }, { from: 'vv' }, { from: 'sys' }], ai())).toBe('none');
    expect(mergeRedraft(customerLast, { ...ai(), busy: true })).toBe('none');
    expect(mergeRedraft(customerLast, undefined, true)).toBe('none');
    expect(mergeRedraft(customerLast, ai(), true)).toBe('redraft');
  });
});

describe('merging two email threads', () => {
  const setup = (opts: { redraft: boolean; draft?: Draft; lastFrom?: string }) => {
    const store = createRealStore();
    const base = initialThreads()[0]!;
    const source: Thread = { ...base, id: 'source', q: null };
    const target: Thread = { ...base, id: 'target', q: null, msgs: [{ from: 'vv', time: '', text: 'Tidigare svar' }, { from: opts.lastFrom ?? 'kund', time: '', text: 'Ny fråga' }] };
    store.actions.update(s => { s.threads = [source, target]; s.drafts = opts.draft ? { target: opts.draft } : {}; });
    const write = vi.fn(async (input: { kind: string }) => input.kind === 'merge-email-thread' ? { id: 'target', redraft: opts.redraft } : null);
    store.connect(write as never, async () => {});
    const interpret = vi.fn(async () => null), reply = vi.fn(async () => ({ text: 'Nytt svar' }));
    store.connectAi({ interpret, write: reply });
    return { store, write, interpret, reply };
  };

  it('with the flag off, merges exactly as before: no AI call', async () => {
    const f = setup({ redraft: false, draft: ai() });
    await f.store.actions.mergeEmailThread('source', 'target');
    expect(f.write).toHaveBeenCalledWith({ kind: 'merge-email-thread', sourceId: 'source', targetId: 'target' });
    expect(f.interpret).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().toast).toBe('Trådarna är sammanslagna.');
  });
  it("with the flag on, writes a new draft from the whole conversation when the kept one is the AI's", async () => {
    const f = setup({ redraft: true, draft: ai() });
    await f.store.actions.mergeEmailThread('source', 'target');
    await vi.waitFor(() => expect(f.reply).toHaveBeenCalledWith('target', 'std', 'email'));
    expect(f.interpret).toHaveBeenCalledWith('target');
    expect(f.store.getSnapshot().toast).toBe(MERGE_REDRAFT_TOAST);
  });
  it("never replaces a person's draft", async () => {
    const f = setup({ redraft: true, draft: { ...ai('Mitt svar'), edited: true } });
    await f.store.actions.mergeEmailThread('source', 'target');
    expect(f.interpret).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().toast).toBe(MERGE_KEPT_EDITED_TOAST);
  });
  it('writes nothing when the company wrote last', async () => {
    const f = setup({ redraft: true, draft: ai(), lastFrom: 'vv' });
    await f.store.actions.mergeEmailThread('source', 'target');
    expect(f.interpret).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled();
  });
});
