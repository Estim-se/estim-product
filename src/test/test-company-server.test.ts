import { afterEach, describe, expect, it, vi } from 'vitest';
import { featureForCompany, featureOnForCaller, featuresView, requireFeature, requireFeaturePart, testCompaniesEnabled, viewChannels } from '@/lib/test-company.server';
import { priceGapChannelList } from '@/lib/price-gap-flag.server';
import { FEATURE_OFF_MESSAGE } from '@/lib/test-company-rules';
import type { FeatureFlag } from '../../supabase/functions/_shared/feature-flag';

// Server side of flags with a test mode (main switch TEST_COMPANY). The caller's client is a fake that records every
// table it is asked for; "untouchable" fails the test on any access, so a refusal must come before the first read.

type Answer = { data: unknown; error: { code?: string } | null };
function fakeDb(answers: Record<string, Answer>) {
  const reads: string[] = [];
  const chain = (answer: Answer): unknown => new Proxy({}, {
    get: (_t, key) => key === 'then' ? (ok: (v: Answer) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer).then(ok, bad)
      : key === 'maybeSingle' ? () => Promise.resolve(answer) : () => chain(answer),
  });
  return { db: { from: (table: string) => { reads.push(table); return chain(answers[table] ?? { data: [], error: null }); } }, reads };
}
const untouchable = new Proxy({}, { get: (_t, key) => { throw new Error(`database touched: ${String(key)}`); } });
const X = 'X' as FeatureFlag;

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('featuresView (loadWorkspace)', () => {
  it('is null and reads nothing while TEST_COMPANY is off and no listed flag is live', async () => {
    expect(await featuresView(untouchable, true, {}, ['X', 'Y'])).toBeNull();
    expect(await featuresView(untouchable, true, { TEST_COMPANY: '0', X: 'off' }, ['X'])).toBeNull();
    expect(await featuresView(untouchable, true, {}, [])).toBeNull();
  });

  it('reports a live flag without a read when the main switch is off', async () => {
    expect(await featuresView(untouchable, true, { X: 'live' }, ['X', 'Y'])).toEqual({ on: ['X'], testCompany: false, testCompanies: false, parts: {} });
  });

  it('reads the mark and the ticks under RLS for a test company and turns on only ticked flags', async () => {
    const { db, reads } = fakeDb({ test_companies: { data: [{ company_id: 'c' }], error: null }, feature_tests: { data: [{ flag: 'X' }, { flag: 'GONE' }], error: null } });
    expect(await featuresView(db, true, { TEST_COMPANY: '1', Z: 'off' }, ['X', 'Y', 'Z'])).toEqual({ on: ['X'], testCompany: true, testCompanies: true, parts: {} });
    expect(reads.sort()).toEqual(['feature_tests', 'test_companies']);
  });

  it('turns nothing on for a company that is not a test company (RLS shows it no ticks)', async () => {
    const { db } = fakeDb({ test_companies: { data: [], error: null }, feature_tests: { data: [], error: null } });
    expect(await featuresView(db, true, { TEST_COMPANY: '1' }, ['X'])).toEqual({ on: [], testCompany: false, testCompanies: true, parts: {} });
  });

  it('reads nothing for an admin without a company', async () => {
    expect(await featuresView(untouchable, false, { TEST_COMPANY: '1', Y: 'live' }, ['X', 'Y'])).toEqual({ on: ['Y'], testCompany: false, testCompanies: true, parts: {} });
  });

  it('skips the tick read when no listed flag is left to the page', async () => {
    const { db, reads } = fakeDb({ test_companies: { data: [{ company_id: 'c' }], error: null } });
    expect(await featuresView(db, true, { TEST_COMPANY: '1', X: 'live' }, ['X'])).toEqual({ on: ['X'], testCompany: true, testCompanies: true, parts: {} });
    expect(reads).toEqual(['test_companies']);
  });

  it('fails closed on missing SQL or a failed read and still answers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const answers of [
      { test_companies: { data: null, error: { code: 'PGRST205' } }, feature_tests: { data: null, error: { code: 'PGRST205' } } },
      { test_companies: { data: [{ company_id: 'c' }], error: null }, feature_tests: { data: null, error: { code: 'XX000' } } },
    ]) {
      expect((await featuresView(fakeDb(answers).db, true, { TEST_COMPANY: '1' }, ['X']))?.on).toEqual([]);
    }
    expect(console.error).not.toHaveBeenCalled();
  });

  it('takes the ticks as they are: a tick exists only in a test company, so an unreadable mark only hides the label', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = fakeDb({ test_companies: { data: null, error: { code: 'XX000' } }, feature_tests: { data: [{ flag: 'X' }], error: null } });
    expect(await featuresView(db, true, { TEST_COMPANY: '1' }, ['X'])).toEqual({ on: ['X'], testCompany: false, testCompanies: true, parts: {} });
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});

describe('featuresView with flags with parts', () => {
  const listed = { PRICE_GAP_BOX: { label: 'Prisrutan', added: '2026-12-11', parts: ['email', 'whatsapp'] as const }, X: { label: 'X', added: '2026-12-11' } };

  it('gives the live channels without a read while TEST_COMPANY is off', async () => {
    expect(await featuresView(untouchable, true, { PRICE_GAP_BOX: 'email' }, listed)).toEqual({ on: [], parts: { PRICE_GAP_BOX: ['email'] }, testCompany: false, testCompanies: false });
    expect(await featuresView(untouchable, true, { PRICE_GAP_BOX: 'test' }, listed)).toBeNull();
  });

  it('adds the channels ticked for the caller\'s company', async () => {
    const { db, reads } = fakeDb({ test_companies: { data: [{ company_id: 'c' }], error: null }, feature_tests: { data: [{ flag: 'PRICE_GAP_BOX_WHATSAPP' }], error: null } });
    expect(await featuresView(db, true, { TEST_COMPANY: '1', PRICE_GAP_BOX: 'email,test' }, listed)).toEqual({ on: [], parts: { PRICE_GAP_BOX: ['email', 'whatsapp'] }, testCompany: true, testCompanies: true });
    expect(reads.sort()).toEqual(['feature_tests', 'test_companies']);
  });

  it('feeds loadWorkspace the same lists as before when nothing is chosen', () => {
    for (const value of ['', 'off', 'email', 'whatsapp, email', '1']) {
      const env = { PRICE_GAP_BOX: value };
      expect(viewChannels(null, 'PRICE_GAP_BOX', env)).toEqual(priceGapChannelList(env));
    }
    expect(viewChannels({ on: [], parts: { PRICE_GAP_BOX: ['whatsapp'] }, testCompany: true, testCompanies: true }, 'PRICE_GAP_BOX', {})).toEqual(['whatsapp']);
  });
});

describe('requireFeaturePart (a server function of one part)', () => {
  const P = 'PRICE_GAP_BOX' as const;
  it('passes a live part without a read and refuses an off part before the database', async () => {
    await expect(requireFeaturePart(untouchable, P, 'email', { PRICE_GAP_BOX: 'email' })).resolves.toBeUndefined();
    await expect(requireFeaturePart(untouchable, P, 'whatsapp', { PRICE_GAP_BOX: 'email', TEST_COMPANY: '1' })).rejects.toThrow(FEATURE_OFF_MESSAGE);
    await expect(requireFeaturePart(untouchable, P, 'email', { PRICE_GAP_BOX: 'test' })).rejects.toThrow(FEATURE_OFF_MESSAGE);
  });
  it('reads only that part\'s choice under RLS in test mode', async () => {
    const on = fakeDb({ feature_tests: { data: { flag: 'PRICE_GAP_BOX_WHATSAPP' }, error: null } });
    await expect(requireFeaturePart(on.db, P, 'whatsapp', { PRICE_GAP_BOX: 'email,test', TEST_COMPANY: '1' })).resolves.toBeUndefined();
    expect(on.reads).toEqual(['feature_tests']);
    await expect(requireFeaturePart(fakeDb({ feature_tests: { data: null, error: null } }).db, P, 'whatsapp', { PRICE_GAP_BOX: 'test', TEST_COMPANY: '1' })).rejects.toThrow(FEATURE_OFF_MESSAGE);
  });
});

describe('requireFeature (first line of a server function)', () => {
  it('refuses before the database when the flag is off, or left to the page while TEST_COMPANY is off', async () => {
    for (const env of [{ X: 'off', TEST_COMPANY: '1' }, {}, { TEST_COMPANY: '0' }, { X: 'typo', TEST_COMPANY: '1' }]) {
      await expect(requireFeature(untouchable, X, env)).rejects.toThrow(FEATURE_OFF_MESSAGE);
    }
  });

  it('passes a live flag without a read', async () => {
    await expect(requireFeature(untouchable, X, { X: 'live' })).resolves.toBeUndefined();
  });

  it('reads only the tick under RLS in test mode', async () => {
    const on = fakeDb({ feature_tests: { data: { flag: 'X' }, error: null } });
    await expect(requireFeature(on.db, X, { TEST_COMPANY: '1' })).resolves.toBeUndefined();
    expect(on.reads).toEqual(['feature_tests']);
    const off = fakeDb({ feature_tests: { data: null, error: null } });
    await expect(requireFeature(off.db, X, { TEST_COMPANY: '1' })).rejects.toThrow(FEATURE_OFF_MESSAGE);
    expect(await featureOnForCaller(fakeDb({ feature_tests: { data: null, error: { code: '42P01' } } }).db, 'X', { TEST_COMPANY: '1' })).toBe(false);
  });

  it('reads process.env by default', async () => {
    vi.stubEnv('TEST_COMPANY', '');
    vi.stubEnv('X', '');
    expect(testCompaniesEnabled()).toBe(false);
    await expect(requireFeature(untouchable, X)).rejects.toThrow(FEATURE_OFF_MESSAGE);
    vi.stubEnv('X', 'live');
    await expect(requireFeature(untouchable, X)).resolves.toBeUndefined();
  });
});

describe('featureForCompany (jobs with the service role)', () => {
  it('uses the shared rule: no read when off or live, this company\'s tick otherwise', async () => {
    expect(await featureForCompany(untouchable, 'c', X, {})).toBe(false);
    expect(await featureForCompany(untouchable, 'c', X, { X: 'live' })).toBe(true);
    const { db, reads } = fakeDb({ feature_tests: { data: { flag: 'X' }, error: null } });
    expect(await featureForCompany(db, 'c', X, { TEST_COMPANY: '1' })).toBe(true);
    expect(reads).toEqual(['feature_tests']);
  });
});
