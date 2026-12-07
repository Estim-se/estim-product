import { afterEach, describe, expect, it, vi } from 'vitest';

// Anbud behind the server flag ANBUD_ENABLED (off by default): every tender server function and the public
// tender-job route refuse before touching the database. No network, no real Supabase.
type Handler = (opts: { data?: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    const api = { middleware: () => api, inputValidator: () => api, handler: (fn: Handler) => (opts: { data?: unknown; context?: unknown }) => fn(opts) };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
const fx = vi.hoisted(() => ({ step: vi.fn(async () => 'done') }));
vi.mock('@/lib/tender-job.server', () => ({ runTenderJobStep: fx.step }));

import { anbudEnabled, requireAnbudEnabled } from '@/lib/anbud-flag.server';
import { anbudVisible } from '@/lib/anbud-flag';
import * as tenders from '@/lib/tenders.functions';
import * as job from '@/lib/tender-job.functions';
import * as insights from '@/lib/tender-insights.functions';
import * as quantities from '@/lib/tender-quantities.functions';
import * as calculation from '@/lib/tender-calculation.functions';
import * as watch from '@/lib/tender-watch.functions';

// Any database access fails the test: a refused call must stop before the first read.
const untouchable = new Proxy({}, { get: (_t, key) => { throw new Error(`database touched: ${String(key)}`); } });
const context = { supabase: untouchable, userId: 'user-1' };
const ID = '11111111-1111-4111-8111-111111111111';

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('anbud flag helpers', () => {
  it('is on only for ANBUD_ENABLED=1', () => {
    expect(anbudEnabled({})).toBe(false);
    expect(anbudEnabled({ ANBUD_ENABLED: '0' })).toBe(false);
    expect(anbudEnabled({ ANBUD_ENABLED: 'true' })).toBe(false);
    expect(anbudEnabled({ ANBUD_ENABLED: '1' })).toBe(true);
    expect(() => requireAnbudEnabled({})).toThrow('Anbud är inte aktiverat.');
    expect(() => requireAnbudEnabled({ ANBUD_ENABLED: '1' })).not.toThrow();
  });
  it('reads process.env by default', () => {
    vi.stubEnv('ANBUD_ENABLED', '');
    expect(anbudEnabled()).toBe(false);
    vi.stubEnv('ANBUD_ENABLED', '1');
    expect(anbudEnabled()).toBe(true);
  });
  it('shows Anbud in the app only when the workspace says the flag is on', () => {
    expect(anbudVisible(null)).toBe(false);
    expect(anbudVisible({ data: null })).toBe(false);
    expect(anbudVisible({ data: {} })).toBe(false);
    expect(anbudVisible({ data: { anbudEnabled: false } })).toBe(false);
    expect(anbudVisible({ data: { anbudEnabled: true } })).toBe(true);
  });
});

const refused = {
  tenders: ['listTenders', 'listTenderDocuments', 'createTender', 'completeTender', 'cancelTenderUpload', 'openTenderDocument', 'beginTenderAnalysis', 'abortTenderAnalysis', 'analyzeTenderDocument'],
  job: ['startTenderJob', 'getTenderJob', 'nudgeTenderJob', 'recalculateTenderJob', 'rerunTenderRisks', 'rereadTenderJob'],
  insights: ['getTenderInsights', 'analyzeTenderInsights'],
  quantities: ['getTenderQuantities', 'analyzeTenderQuantities'],
  calculation: ['getTenderCalculationSettings', 'saveTenderCalculationSettings', 'getTenderCalculationMatches', 'matchTenderCalculation', 'saveTenderCalculationMatches'],
  watch: ['refreshTenderWatch', 'saveTenderWatchRegions', 'markTenderWatchSeen', 'updateTenderWatchHit'],
} as const;
const modules: Record<keyof typeof refused, Record<string, unknown>> = { tenders, job, insights, quantities, calculation, watch };

describe('tender server functions with ANBUD_ENABLED off', () => {
  for (const [file, names] of Object.entries(refused) as [keyof typeof refused, readonly string[]][]) {
    for (const name of names) {
      it(`${file}: ${name} refuses without touching the database`, async () => {
        vi.stubEnv('ANBUD_ENABLED', '');
        const fn = modules[file][name] as (opts: unknown) => Promise<unknown>;
        expect(typeof fn).toBe('function');
        await expect(fn({ data: { id: ID, run: ID, force: false }, context })).rejects.toThrow('Anbud är inte aktiverat.');
      });
    }
  }
  it('getTenderWatch reports the watch as off, also when ANBUD_BEVAKNING is on', async () => {
    vi.stubEnv('ANBUD_ENABLED', '');
    vi.stubEnv('ANBUD_BEVAKNING', '1');
    await expect((watch.getTenderWatch as unknown as (o: unknown) => Promise<unknown>)({ context })).resolves.toEqual({ enabled: false });
  });
  it('passes the gate when ANBUD_ENABLED=1 (the next step reaches the database)', async () => {
    vi.stubEnv('ANBUD_ENABLED', '1');
    await expect((tenders.listTenders as unknown as (o: unknown) => Promise<unknown>)({ context })).rejects.toThrow('database touched');
  });
});

describe('public tender-job route', () => {
  async function post(body: unknown) {
    const { Route } = await import('@/routes/api/public/tender-job');
    const handler = (Route as unknown as { options: { server: { handlers: { POST: (o: { request: Request }) => Promise<Response> } } } }).options.server.handlers.POST;
    return handler({ request: new Request('https://app.test/api/public/tender-job', { method: 'POST', body: JSON.stringify(body) }) });
  }
  const body = { tender: ID, token: 'a'.repeat(64) };
  it('answers 404 and runs no step when ANBUD_ENABLED is off', async () => {
    vi.stubEnv('ANBUD_ENABLED', '');
    const response = await post(body);
    expect(response.status).toBe(404);
    expect(fx.step).not.toHaveBeenCalled();
  });
  it('runs the step as before when ANBUD_ENABLED=1', async () => {
    vi.stubEnv('ANBUD_ENABLED', '1');
    const response = await post(body);
    expect(response.status).toBe(200);
    expect(fx.step).toHaveBeenCalledWith(ID, 'a'.repeat(64));
  });
});
