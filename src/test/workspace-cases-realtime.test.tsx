// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { CASES_REALTIME_TABLES, REALTIME_TABLES } from '@/lib/realtime-refresh';

type PgFilter = { event: string; schema: string; table: string; filter?: string };
type FakeChannel = {
  name: string;
  listeners: Array<{ filter: PgFilter; handler: () => void }>;
  subscribeArgs: unknown[];
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
};

const fx = vi.hoisted(() => ({
  channels: [] as FakeChannel[],
  removed: [] as string[],
  workspace: null as Record<string, unknown> | null,
  loadCalls: 0,
  queryClient: { clear: vi.fn(), cancelQueries: vi.fn(), invalidateQueries: vi.fn() },
  router: { invalidate: vi.fn() },
  navigate: vi.fn(),
}));

function makeChannel(name: string): FakeChannel {
  const listeners: FakeChannel['listeners'] = [];
  const subscribeArgs: unknown[] = [];
  const ch: FakeChannel = {
    name,
    listeners,
    subscribeArgs,
    on: vi.fn((_type: string, filter: PgFilter, handler: () => void) => {
      listeners.push({ filter, handler });
      return ch;
    }),
    subscribe: vi.fn((cb?: (status: string) => void) => {
      subscribeArgs.push(cb);
      return ch;
    }),
  };
  fx.channels.push(ch);
  return ch;
}

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => fx.queryClient,
}));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => fx.router,
  useNavigate: () => fx.navigate,
  useRouterState: () => '/inkorg',
}));
vi.mock('@tanstack/react-start', () => ({
  useServerFn: (fn: unknown) => fn,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { user: { id: 'u1' } } }, error: null })),
      getUser: vi.fn(async () => ({ data: { user: { id: 'u1' } }, error: null })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn(async () => ({ error: null })),
    },
    channel: vi.fn((name: string) => makeChannel(name)),
    removeChannel: vi.fn((ch: FakeChannel) => {
      fx.removed.push(ch.name);
      return Promise.resolve('ok');
    }),
  },
}));
vi.mock('@/lib/real.functions', () => ({
  loadWorkspace: vi.fn(async () => {
    fx.loadCalls += 1;
    return fx.workspace;
  }),
  mutateWorkspace: vi.fn(async () => ({})),
}));
vi.mock('@/lib/thread-history.functions', () => ({
  getThreadHistory: vi.fn(async () => ({ messages: [], hasOlder: false })),
  getOlderMessages: vi.fn(async () => ({ messages: [], hasOlder: false })),
}));
vi.mock('@/lib/ai-client', () => ({
  interpretRequest: vi.fn(),
  writeReply: vi.fn(),
}));
vi.mock('@/lib/channel.functions', () => ({
  sendMessage: vi.fn(),
}));
vi.mock('@/lib/person-draft.functions', () => ({
  keepDraftHold: vi.fn(),
}));

import { useWorkspace, WorkspaceProvider } from '@/components/estim/workspace-provider';

function CompanyProbe() {
  const { data } = useWorkspace();
  return <span data-testid="company">{data?.company?.id ?? 'loading'}</span>;
}

function baseWorkspace(parts?: Record<string, string[]>) {
  return {
    company: { id: 'c1', name: 'Test El AB', slug: 'test-el', settings: {}, channels: {} },
    profile: { id: 'u1', name: 'Anna', role: 'admin', email: 'anna@example.test' },
    platform: false,
    threads: [],
    messages: [],
    drafts: [],
    customers: [],
    quotes: [],
    moments: [],
    audit: [],
    documents: [],
    ...(parts ? { features: { on: [], parts, testCompany: true, testCompanies: true } } : {}),
  };
}

describe('WorkspaceProvider cases realtime channel', () => {
  beforeEach(() => {
    fx.channels = [];
    fx.removed = [];
    fx.loadCalls = 0;
    vi.stubEnv('VITE_INBOX_REALTIME', 'true');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('adds zero extra channels when CASES is off for all channels', async () => {
    fx.workspace = baseWorkspace({ CASES: [] });
    render(<WorkspaceProvider><div /></WorkspaceProvider>);
    await waitFor(() => expect(fx.channels.map(c => c.name)).toEqual(['workspace:c1']));
    const main = fx.channels[0]!;
    expect(main.listeners.map(l => l.filter.table)).toEqual([...REALTIME_TABLES]);
    expect(typeof main.subscribeArgs[0]).toBe('function');
  });

  it('subscribes to all four case tables on a separate channel when CASES is on and refreshes on events', async () => {
    fx.workspace = baseWorkspace({ CASES: ['email'] });
    const view = render(<WorkspaceProvider><div /></WorkspaceProvider>);
    await waitFor(() => expect(fx.channels.map(c => c.name)).toEqual(['workspace:c1', 'workspace-cases:c1']));

    const main = fx.channels.find(c => c.name === 'workspace:c1')!;
    const cases = fx.channels.find(c => c.name === 'workspace-cases:c1')!;

    expect(main.listeners.map(l => l.filter.table)).toEqual([...REALTIME_TABLES]);
    expect(cases.listeners.map(l => l.filter)).toEqual(
      CASES_REALTIME_TABLES.map(table => ({
        event: '*',
        schema: 'public',
        table,
        filter: 'company_id=eq.c1',
      })),
    );
    // Separate channel must not attach a status handler to realtimeLive, so main stays unaffected before SQL is applied.
    expect(cases.subscribeArgs[0]).toBeUndefined();

    const before = fx.loadCalls;
    cases.listeners.find(l => l.filter.table === 'case_choices')!.handler();
    await waitFor(() => expect(fx.loadCalls).toBe(before + 1));

    view.unmount();
    expect(fx.removed).toContain('workspace:c1');
    expect(fx.removed).toContain('workspace-cases:c1');
  });

  it('also enables the cases realtime channel when only the whatsapp part is on', async () => {
    fx.workspace = baseWorkspace({ CASES: ['whatsapp'] });
    render(<WorkspaceProvider><div /></WorkspaceProvider>);
    await waitFor(() => expect(fx.channels.map(c => c.name)).toEqual(['workspace:c1', 'workspace-cases:c1']));
  });

  it('creates no realtime channels when VITE_INBOX_REALTIME is off even if CASES is on', async () => {
    vi.stubEnv('VITE_INBOX_REALTIME', 'false');
    fx.workspace = baseWorkspace({ CASES: ['email', 'whatsapp'] });
    render(<WorkspaceProvider><CompanyProbe /></WorkspaceProvider>);
    await waitFor(() => expect(screen.getByTestId('company').textContent).toBe('c1'));
    expect(fx.loadCalls).toBe(1);
    expect(fx.channels).toEqual([]);
  });
});
