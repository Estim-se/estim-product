import { describe, expect, it } from 'vitest';
import {
  FEATURE_FLAGS, featureForCompany, featureInfoProblems, flagOn, secretState, testCompaniesOn, type FeatureFlag, type FeatureInfo, type TableReader,
} from '../../supabase/functions/_shared/feature-flag';
import { featureVisible, isTestCompany, testCompaniesVisible } from '@/lib/feature-flag';

// Flags with a test mode (main switch TEST_COMPANY): one set of rules for the app server, the browser and the Edge
// Functions. No network and no database: reads go to a fake that records them.

describe('secret values', () => {
  it('reads live, off and "the page decides", and treats anything unknown as off', () => {
    for (const value of [undefined, null, '', '  ']) expect(secretState(value)).toBe('page');
    for (const value of ['live', 'LIVE', ' 1 ', 'true', 'on']) expect(secretState(value)).toBe('live');
    for (const value of ['off', '0', 'false', 'test', 'yes', 'lvie', '2']) expect(secretState(value)).toBe('off');
  });

  it('keeps the main switch off unless TEST_COMPANY is on', () => {
    for (const value of [undefined, '', '0', 'off', 'test']) expect(testCompaniesOn(value)).toBe(false);
    for (const value of ['1', 'true', 'on', 'live']) expect(testCompaniesOn(value)).toBe(true);
  });
});

describe('flagOn', () => {
  const all = [false, true].flatMap(testCompaniesOn => [false, true].flatMap(testCompany => [false, true].map(ticked => ({ testCompaniesOn, testCompany, ticked }))));

  it('live is on and off is off for every company, whatever the page says', () => {
    for (const place of all) {
      expect(flagOn('live', place)).toBe(true);
      expect(flagOn('off', place)).toBe(false);
    }
  });

  it('otherwise is on only for a test company, with the main switch on and the flag ticked', () => {
    for (const place of all) expect(flagOn('page', place)).toBe(place.testCompaniesOn && place.testCompany && place.ticked);
  });
});

describe('the registry', () => {
  it('lists only well-formed flags with a real date', () => {
    expect(Object.entries(FEATURE_FLAGS as Record<string, FeatureInfo>).flatMap(([name, info]) => featureInfoProblems(name, info))).toEqual([]);
  });

  it('finds every kind of mistake in an entry', () => {
    expect(featureInfoProblems('NY_GREJ', { label: 'Ny grej', group: 'Samtal', added: '2026-12-13' })).toEqual([]);
    expect(featureInfoProblems('ny-grej', { label: 'x', added: '2026-12-13' })).toHaveLength(1);
    expect(featureInfoProblems('TEST_COMPANY', { label: 'x', added: '2026-12-13' })).toHaveLength(1);
    expect(featureInfoProblems('X', { label: ' ', added: '2026-12-13' })).toEqual(['X: label is empty']);
    expect(featureInfoProblems('X', { label: 'x', group: '', added: '2026-12-13' })).toEqual(['X: group is empty']);
    for (const added of ['2026-13-01', '2026-02-30', '13/12/2026', '2026-1-1', '']) expect(featureInfoProblems('X', { label: 'x', added })).toHaveLength(1);
  });
});

function fakeDb(answers: Record<string, { data: unknown; error: { code?: string } | null } | Error>) {
  const reads: string[] = [];
  const db: TableReader = {
    from(table: string) {
      reads.push(table);
      const answer = answers[table] ?? { data: null, error: null };
      const query = {
        eq: () => query,
        maybeSingle: () => answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok),
      };
      return { select: () => query as never };
    },
  };
  return { db, reads };
}

describe('featureForCompany (Edge Functions and jobs)', () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  const C = '11111111-1111-4111-8111-111111111111';

  it('answers live and off without a read, and everything while TEST_COMPANY is off', async () => {
    for (const [values, expected] of [[{ X: 'live' }, true], [{ X: 'off', TEST_COMPANY: '1' }, false], [{}, false], [{ TEST_COMPANY: '0' }, false]] as const) {
      const { db, reads } = fakeDb({});
      expect(await featureForCompany(env(values), db, C, 'X')).toBe(expected);
      expect(reads).toEqual([]);
    }
  });

  it('reads the mark and the tick, and is on only with both', async () => {
    const mark = { data: { company_id: C }, error: null }, tick = { data: { flag: 'X' }, error: null }, none = { data: null, error: null };
    for (const [answers, expected] of [[{ test_companies: mark, feature_tests: tick }, true], [{ test_companies: none, feature_tests: tick }, false], [{ test_companies: mark, feature_tests: none }, false]] as const) {
      const { db, reads } = fakeDb(answers);
      expect(await featureForCompany(env({ TEST_COMPANY: '1' }), db, C, 'X')).toBe(expected);
      expect(reads.sort()).toEqual(['feature_tests', 'test_companies']);
    }
  });

  it('counts a failed read, missing SQL or a thrown error as off', async () => {
    const mark = { data: { company_id: C }, error: null }, tick = { data: { flag: 'X' }, error: null };
    for (const answers of [{ test_companies: { data: null, error: { code: '42P01' } }, feature_tests: tick }, { test_companies: mark, feature_tests: { data: null, error: { code: 'XX000' } } }, { test_companies: mark, feature_tests: new Error('network') }]) {
      expect(await featureForCompany(env({ TEST_COMPANY: '1' }), fakeDb(answers).db, C, 'X')).toBe(false);
    }
  });

  it('never reads for a name that is not a flag name', async () => {
    const { db, reads } = fakeDb({});
    expect(await featureForCompany(env({ TEST_COMPANY: '1' }), db, C, 'not-a-flag')).toBe(false);
    expect(reads).toEqual([]);
  });
});

describe('the browser helpers', () => {
  const X = 'X' as FeatureFlag;
  it('show nothing while the workspace has no features', () => {
    for (const workspace of [null, undefined, {}, { data: null }, { data: {} }, { data: { features: undefined } }]) {
      expect(featureVisible(workspace, X)).toBe(false);
      expect(isTestCompany(workspace)).toBe(false);
      expect(testCompaniesVisible(workspace)).toBe(false);
    }
  });
  it('follow what the server said', () => {
    const workspace = { data: { features: { on: ['X'], testCompany: true, testCompanies: true } } };
    expect(featureVisible(workspace, X)).toBe(true);
    expect(featureVisible(workspace, 'Y' as FeatureFlag)).toBe(false);
    expect(isTestCompany(workspace)).toBe(true);
    expect(testCompaniesVisible({ data: { features: { on: [], testCompany: false, testCompanies: true } } })).toBe(true);
  });
});
