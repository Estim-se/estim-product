import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

// Hem with the server flag ANBUD_ENABLED: off means no tender read and no Anbud section, jump link or count, even if
// tender rows were cached earlier.
const fx = vi.hoisted(() => ({
  anbud: false, list: vi.fn(), navigate: vi.fn(),
  queries: [] as { queryKey: unknown[]; enabled?: boolean }[],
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
vi.mock('@/lib/tenders.functions', () => ({ listTenders: fx.list }));
vi.mock('@/components/estim/v2/tenders-v2', () => ({ useTenderReview: () => ({}) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: [], drafts: {} }, actions: {} }) }));
vi.mock('@/lib/new-ui', async orig => ({ ...(await orig<typeof import('@/lib/new-ui')>()), useNewUi: () => true }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  mode: 'real', data: { company: { id: 'c1' }, profile: { display_name: 'Kim' }, messages: [], drafts: [], documentLibrary: [], anbudEnabled: fx.anbud },
}) }));

import { HemPage } from '@/components/estim/v2/hem-page';

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.anbud = false; fx.queries = []; });
const tenderQuery = () => fx.queries.find(q => q.queryKey[0] === 'tenders');

describe('Hem and ANBUD_ENABLED', () => {
  it('does not read tenders and shows no Anbud section, link or count when the flag is off', () => {
    const view = render(<HemPage />);
    expect(tenderQuery()?.enabled).toBe(false);
    expect(fx.list).not.toHaveBeenCalled();
    expect(view.container.querySelector('#hem-tenders-heading')).toBeNull();
    expect(view.container.querySelector('a[href="/anbud"]')).toBeNull();
    expect(view.container.querySelector('a[href="#hem-tenders-heading"]')).toBeNull();
    expect(view.queryByText(/Anbud/)).toBeNull();
    // With nothing else waiting, Hem shows its empty state.
    expect(view.getByText('Allt är besvarat. Nya förfrågningar hamnar här.')).toBeDefined();
  });
  it('reads tenders and shows the Anbud section when the flag is on', () => {
    fx.anbud = true;
    const view = render(<HemPage />);
    expect(tenderQuery()?.enabled).toBe(true);
    expect(view.container.querySelector('a[href="/anbud"]')).not.toBeNull();
    expect(view.container.querySelector('a[href="#hem-tenders-heading"]')).not.toBeNull();
  });
});
