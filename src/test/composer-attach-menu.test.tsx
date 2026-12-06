import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRealStore } from '@/lib/real-store';
import { initialThreads } from '@/data/inbox';

// The composer has one Bifoga button: its own items (the quote) and, with manual attachments on, Dokument and
// Ladda upp in the same menu. No second Bifoga button appears in the draft.
const fx = vi.hoisted(() => ({ store: null as ReturnType<typeof createRealStore> | null, read: vi.fn(), add: vi.fn(), newUi: true }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search, className }: { children?: React.ReactNode; to: string; search?: Record<string, string>; className?: string }) => {
    const qs = search ? new URLSearchParams(search).toString() : '';
    return <a href={qs ? `${to}?${qs}` : to} className={className}>{children}</a>;
  },
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: { company: { id: 'c1' }, drafts: [] }, realStore: fx.store }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => fx.newUi }));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/draft-attachments.functions', () => ({ getDraftAttachments: fx.read, addLibraryAttachment: fx.add, prepareDraftUpload: vi.fn(), confirmDraftUpload: vi.fn(), removeDraftAttachment: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ upload: vi.fn() }) } } }));
import { Composer } from '@/components/estim/composer';

afterEach(() => { cleanup(); vi.resetAllMocks(); });

function mount(newUi: boolean, att: string[] = []) {
  fx.newUi = newUi;
  const store = createRealStore();
  store.connect(vi.fn(async () => null), async () => {});
  fx.store = store;
  const base = initialThreads()[0]!;
  const t = { ...base, q: base.q ?? { nr: 101, owners: 1, addOn: false, prisform: 'ungefar', lines: [] } as never, msgs: [{ from: 'kund', text: 'Fråga', time: '10:00' }] };
  store.actions.update(s => { s.threads = [t]; s.drafts[t.id] = { text: 'Hej', v: 'std', ch: 'email', att, edited: false }; });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Composer thread={t} /></QueryClientProvider>);
  return t;
}

describe.each([['new look', true], ['old look', false]])('composer Bifoga menu (%s)', (_name, newUi) => {
  it('shows the quote, Dokument and Ladda upp in one menu, and Dokument lists the library there', async () => {
    fx.read.mockResolvedValue({ enabled: true, items: [], library: [{ id: 'd1', name: 'Försäkringsbevis' }] });
    fx.add.mockResolvedValue({ ok: true });
    const t = mount(newUi);
    await waitFor(() => expect(fx.read).toHaveBeenCalled());
    const buttons = await screen.findAllByRole('button', { name: 'Bifoga' });
    expect(buttons).toHaveLength(1);
    fireEvent.keyDown(buttons[0]!, { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: /Offert #/ })).toBeDefined();
    expect(await screen.findByRole('menuitem', { name: 'Ladda upp' })).toBeDefined();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Dokument' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Försäkringsbevis' }));
    await waitFor(() => expect(fx.add).toHaveBeenCalledWith({ data: { threadId: t.id, documentId: 'd1' } }));
  });
  it('with manual attachments off, keeps only its own items', async () => {
    fx.read.mockResolvedValue({ enabled: false });
    mount(newUi);
    await waitFor(() => expect(fx.read).toHaveBeenCalled());
    fireEvent.keyDown(screen.getByRole('button', { name: 'Bifoga' }), { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: /Offert #/ })).toBeDefined();
    expect(screen.queryByRole('menuitem', { name: 'Dokument' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Ladda upp' })).toBeNull();
  });
});

describe('attached quote in the new-look composer', () => {
  it('shows the quote card inside the text box, under the text, and no second chip for it', async () => {
    fx.read.mockResolvedValue({ enabled: true, items: [], library: [] });
    const t = mount(true, ['Offert #101']);
    await waitFor(() => expect(fx.read).toHaveBeenCalled());
    const card = screen.getByRole('button', { name: /Offert #101.*Bifogas med svaret/ });
    expect(card.closest('.cmp-b')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Öppna Offert #101' })).toBeNull();
    fireEvent.click(card);
    expect(fx.store!.getSnapshot().drawer).toBe(t.id);
    fireEvent.click(screen.getByRole('button', { name: 'Ta bort Offert #101' }));
    expect(fx.store!.getSnapshot().drafts[t.id]!.att).toEqual([]);
  });
});
