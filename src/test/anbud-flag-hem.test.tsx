import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

// Hem with the server flag ANBUD_ENABLED: off means no tender read, no Anbud section, jump link or count, even if
// tender rows were cached earlier, and none of the Anbud code is loaded.
const fx = vi.hoisted(() => ({
  anbud: false, navigate: vi.fn(), list: vi.fn(async () => [] as unknown[]),
  loaded: { cards: 0, functions: 0 },
  queries: [] as { queryKey: unknown[]; enabled?: boolean; queryFn?: () => Promise<unknown> }[],
  tenders: [{ id: 't-1', name: 'Kv. Björken', status: 'ready' }] as unknown[],
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fx.navigate,
  Link: ({ to, children, className }: React.PropsWithChildren<{ to: string; className?: string }>) => <a href={to} className={className}>{children}</a>,
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
// Every query answers an empty list except the tender list, which answers rows whatever `enabled` says (a warm cache).
vi.mock('@tanstack/react-query', async () => ({
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => { fx.queries.push(options); return { data: options.queryKey[0] === 'tenders' ? fx.tenders : [] }; },
  QueryClientContext: (await import('react')).createContext(undefined),
}));
// The factories run only when the module is imported, so the counters show whether Hem loaded any Anbud code.
vi.mock('@/lib/tenders.functions', () => { fx.loaded.functions++; return { listTenders: fx.list }; });
vi.mock('@/components/estim/v2/tenders-v2', () => {
  fx.loaded.cards++;
  return { useTenderReview: () => ({ progress: { done: 1, total: 5, next: { label: 'Kalkyl' } }, deadline: null }) };
});
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: [], drafts: {} }, actions: {} }) }));
vi.mock('@/lib/new-ui', async orig => ({ ...(await orig<typeof import('@/lib/new-ui')>()), useNewUi: () => true }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', data: { company: { id: 'c1' }, profile: { display_name: 'Kim' }, messages: [], drafts: [], documentLibrary: [], anbudEnabled: fx.anbud },
}) }));

import { HemPage } from '@/components/estim/v2/hem-page';

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.anbud = false; fx.queries = []; });
const tenderQuery = () => fx.queries.find(q => q.queryKey[0] === 'tenders');

describe('Hem and ANBUD_ENABLED', () => {
  // Runs first: nothing in this file has imported Anbud code yet.
  it('does not read tenders, load Anbud code or show an Anbud section, link or count when the flag is off', async () => {
    const view = render(<HemPage />);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(tenderQuery()?.enabled).toBe(false);
    expect(fx.list).not.toHaveBeenCalled();
    expect(fx.loaded).toEqual({ cards: 0, functions: 0 });
    expect(view.container.querySelector('#hem-tenders-heading')).toBeNull();
    expect(view.container.querySelector('a[href="/anbud"]')).toBeNull();
    expect(view.container.querySelector('a[href="#hem-tenders-heading"]')).toBeNull();
    expect(view.queryByText(/Anbud/)).toBeNull();
    // With nothing else waiting, Hem shows its empty state.
    expect(view.getByText('Allt är besvarat. Nya förfrågningar hamnar här.')).toBeDefined();
  });
  it('reads tenders through the shared server function and shows the Anbud section when the flag is on', async () => {
    fx.anbud = true;
    const view = render(<HemPage />);
    const query = tenderQuery();
    expect(query?.enabled).toBe(true);
    await query?.queryFn?.();
    expect(fx.list).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('a[href="#hem-tenders-heading"]')).not.toBeNull();
    expect(await view.findByText('Kv. Björken')).toBeDefined();
    expect(view.getByText('1 av 5 steg · Nästa: Kalkyl')).toBeDefined();
  });
});
