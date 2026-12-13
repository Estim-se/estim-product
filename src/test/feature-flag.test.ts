import { describe, expect, it } from 'vitest';
import {
  FEATURE_FLAGS, featureChannelsByCompany, featureChannelsForCompany, featureForCompany, featureInfoProblems, featurePartsForCompany, flagOn, partLabel, partSecretStates, partTickName,
  registryProblems, secretState, testCompaniesOn, threadChannel, type FeatureFlag, type FeatureInfo, type TableReader,
} from '../../supabase/functions/_shared/feature-flag';
import { featurePartVisible, featureVisible, isTestCompany, testCompaniesVisible } from '@/lib/feature-flag';

// Flags with a test mode (main switch TEST_COMPANY): one set of rules for the app server, the browser and the Edge
// Functions. No network and no database: reads go to a fake that records them.

describe('secret values', () => {
  it('reads live, off and "the page decides", and treats anything unknown as off', () => {
    for (const value of [undefined, null, '', '  ', 'test', ' TEST ']) expect(secretState(value)).toBe('page');
    for (const value of ['live', 'LIVE', ' 1 ', 'true', 'on']) expect(secretState(value)).toBe('live');
    for (const value of ['off', '0', 'false', 'testing', 'yes', 'lvie', '2']) expect(secretState(value)).toBe('off');
  });

  it('keeps the main switch off unless TEST_COMPANY is on', () => {
    for (const value of [undefined, '', '0', 'off', 'test']) expect(testCompaniesOn(value)).toBe(false);
    for (const value of ['1', 'true', 'on', 'live']) expect(testCompaniesOn(value)).toBe(true);
  });
});

describe('flagOn', () => {
  const all = [false, true].flatMap(testCompaniesOn => [false, true].map(ticked => ({ testCompaniesOn, ticked })));

  it('live is on and off is off for every company, whatever the page says', () => {
    for (const place of all) {
      expect(flagOn('live', place)).toBe(true);
      expect(flagOn('off', place)).toBe(false);
    }
  });

  it('otherwise is on only where the flag is ticked (a tick exists only in a test company), with the main switch on', () => {
    for (const place of all) expect(flagOn('page', place)).toBe(place.testCompaniesOn && place.ticked);
  });
});

describe('the registry', () => {
  it('lists only well-formed flags with a real date', () => {
    expect(registryProblems(FEATURE_FLAGS as Record<string, FeatureInfo>)).toEqual([]);
  });

  it('finds every kind of mistake in an entry', () => {
    expect(featureInfoProblems('NY_GREJ', { label: 'Ny grej', group: 'Samtal', added: '2026-12-13' })).toEqual([]);
    expect(featureInfoProblems('ny-grej', { label: 'x', added: '2026-12-13' })).toHaveLength(1);
    expect(featureInfoProblems('TEST_COMPANY', { label: 'x', added: '2026-12-13' })).toHaveLength(1);
    expect(featureInfoProblems('X', { label: ' ', added: '2026-12-13' })).toEqual(['X: label is empty']);
    expect(featureInfoProblems('X', { label: 'x', group: '', added: '2026-12-13' })).toEqual(['X: group is empty']);
    for (const added of ['2026-13-01', '2026-02-30', '13/12/2026', '2026-1-1', '']) expect(featureInfoProblems('X', { label: 'x', added })).toHaveLength(1);
  });

  it('checks the parts of a flag with parts and that their saved names are free', () => {
    for (const parts of [['email', 'whatsapp'], ['offert', 'faktura'], ['sms'], ['steg_2']]) expect(featureInfoProblems('X', { label: 'x', added: '2026-12-13', parts })).toEqual([]);
    for (const parts of [[], ['email', 'email'], ['Email'], ['test'], ['live'], ['off'], ['2steg'], ['a-b']]) expect(featureInfoProblems('X', { label: 'x', added: '2026-12-13', parts })).not.toEqual([]);
    expect(featureInfoProblems(`X${'A'.repeat(58)}`, { label: 'x', added: '2026-12-13', parts: ['whatsapp'] })).toHaveLength(1);
    expect(registryProblems({ X: { label: 'x', added: '2026-12-13', parts: ['email'] }, X_EMAIL: { label: 'y', added: '2026-12-13' } })).toEqual(['X_EMAIL is both a flag and X\'s email choice']);
  });

  it('lists PRICE_GAP_BOX and QUOTE_KEEP_EDITS with email and WhatsApp as parts', () => {
    for (const name of ['PRICE_GAP_BOX', 'QUOTE_KEEP_EDITS'] as const) expect(FEATURE_FLAGS[name].parts).toEqual(['email', 'whatsapp']);
  });
});

describe('secrets of a flag with parts', () => {
  const both = ['email', 'whatsapp'] as const;
  const read = (value: string | undefined) => partSecretStates(value, both);

  it('gives every combination of live, page and off per channel', () => {
    expect(read('test')).toEqual({ email: 'page', whatsapp: 'page' });
    expect(read(undefined)).toEqual({ email: 'page', whatsapp: 'page' });
    expect(read('')).toEqual({ email: 'page', whatsapp: 'page' });
    expect(read('email,test')).toEqual({ email: 'live', whatsapp: 'page' });
    expect(read(' WhatsApp , Test ')).toEqual({ email: 'page', whatsapp: 'live' });
    expect(read('email,whatsapp')).toEqual({ email: 'live', whatsapp: 'live' });
    expect(read('live')).toEqual({ email: 'live', whatsapp: 'live' });
    expect(read('email')).toEqual({ email: 'live', whatsapp: 'off' });
    expect(read('whatsapp')).toEqual({ email: 'off', whatsapp: 'live' });
    for (const value of ['off', '0', 'false', 'email,off', 'test,0']) expect(read(value)).toEqual({ email: 'off', whatsapp: 'off' });
  });

  it('keeps the values these lists had before: a typo or "1" turns nothing on', () => {
    for (const value of ['1', 'true', 'on', 'emial', 'sms']) expect(read(value)).toEqual({ email: 'off', whatsapp: 'off' });
    expect(read('emial,whatsapp')).toEqual({ email: 'off', whatsapp: 'live' });
  });

  it('works the same for any parts: live turns every part on', () => {
    const parts = ['offert', 'faktura', 'paminnelse_2'];
    expect(partSecretStates('live', parts)).toEqual({ offert: 'live', faktura: 'live', paminnelse_2: 'live' });
    expect(partSecretStates('faktura,test', parts)).toEqual({ offert: 'page', faktura: 'live', paminnelse_2: 'page' });
    expect(partSecretStates('offert', parts)).toEqual({ offert: 'live', faktura: 'off', paminnelse_2: 'off' });
  });

  it('names each part\'s choice and label, and maps the stored thread channel', () => {
    expect(partTickName('PRICE_GAP_BOX', 'whatsapp')).toBe('PRICE_GAP_BOX_WHATSAPP');
    expect([partLabel('email'), partLabel('whatsapp'), partLabel('offert'), partLabel('steg_2')]).toEqual(['E-post', 'WhatsApp', 'Offert', 'Steg 2']);
    expect([threadChannel('wa'), threadChannel('whatsapp'), threadChannel('email'), threadChannel('sms'), threadChannel(null)]).toEqual(['whatsapp', 'whatsapp', 'email', null, null]);
  });
});

describe('featureChannelsForCompany (Edge Functions, jobs and workers)', () => {
  const C = '11111111-1111-4111-8111-111111111111', D = '22222222-2222-4222-8222-222222222222';
  const env = (values: Record<string, string>) => (name: string) => values[name];
  const ticks = { data: [{ company_id: C, flag: 'PRICE_GAP_BOX_EMAIL' }, { company_id: D, flag: 'PRICE_GAP_BOX_WHATSAPP' }], error: null };

  it('answers the live channels without a read while TEST_COMPANY is off or nothing is left to the page', async () => {
    for (const [values, expected] of [[{ PRICE_GAP_BOX: 'email' }, ['email']], [{ PRICE_GAP_BOX: 'test' }, []], [{ PRICE_GAP_BOX: 'email,whatsapp', TEST_COMPANY: '1' }, ['email', 'whatsapp']], [{ PRICE_GAP_BOX: 'off', TEST_COMPANY: '1' }, []]] as const) {
      const { db, reads } = fakeDb({});
      expect(await featureChannelsForCompany(env(values), db, C, 'PRICE_GAP_BOX')).toEqual(expected);
      expect(reads).toEqual([]);
    }
  });

  it('adds the channels chosen for this company, one read for several companies', async () => {
    const { db, reads } = fakeDb({ feature_tests: ticks });
    const byCompany = await featureChannelsByCompany(env({ PRICE_GAP_BOX: 'test', TEST_COMPANY: '1' }), db, [C, D, 'other'], 'PRICE_GAP_BOX');
    expect(Object.fromEntries(byCompany)).toEqual({ [C]: ['email'], [D]: ['whatsapp'], other: [] });
    expect(reads).toEqual(['feature_tests']);
    expect(await featureChannelsForCompany(env({ PRICE_GAP_BOX: 'whatsapp,test', TEST_COMPANY: '1' }), fakeDb({ feature_tests: ticks }).db, C, 'PRICE_GAP_BOX')).toEqual(['email', 'whatsapp']);
  });

  it('reads any parts the same way (featurePartsForCompany)', async () => {
    const { db } = fakeDb({ feature_tests: { data: [{ company_id: C, flag: 'PAMINNELSE_FAKTURA' }], error: null } });
    expect(await featurePartsForCompany(env({ PAMINNELSE: 'offert,test', TEST_COMPANY: '1' }), db, C, 'PAMINNELSE', ['offert', 'faktura'])).toEqual(['offert', 'faktura']);
  });

  it('leaves only the live channels on a failed read or missing SQL', async () => {
    for (const answer of [{ data: null, error: { code: '42P01' } }, new Error('network')]) {
      expect(await featureChannelsForCompany(env({ PRICE_GAP_BOX: 'email,test', TEST_COMPANY: '1' }), fakeDb({ feature_tests: answer }).db, C, 'PRICE_GAP_BOX')).toEqual(['email']);
    }
  });
});

function fakeDb(answers: Record<string, { data: unknown; error: { code?: string } | null } | Error>) {
  const reads: string[] = [];
  const filters: [string, string][] = [];
  const db: TableReader = {
    from(table: string) {
      reads.push(table);
      const answer = answers[table] ?? { data: null, error: null };
      const query = {
        eq: (column: string, value: string) => { filters.push([column, value]); return query; },
        in: () => query,
        maybeSingle: () => answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)).then(ok, bad),
      };
      return { select: () => query as never };
    },
  };
  return { db, reads, filters };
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

  it('reads only this company\'s tick, and is on only when it is there', async () => {
    for (const [tick, expected] of [[{ data: { flag: 'X' }, error: null }, true], [{ data: null, error: null }, false]] as const) {
      const { db, reads, filters } = fakeDb({ feature_tests: tick });
      expect(await featureForCompany(env({ TEST_COMPANY: '1' }), db, C, 'X')).toBe(expected);
      expect(reads).toEqual(['feature_tests']);
      expect(filters).toEqual([['company_id', C], ['flag', 'X']]);
    }
  });

  it('counts a failed read, missing SQL or a thrown error as off', async () => {
    for (const answers of [{ feature_tests: { data: null, error: { code: '42P01' } } }, { feature_tests: { data: { flag: 'X' }, error: { code: 'XX000' } } }, { feature_tests: new Error('network') }]) {
      expect(await featureForCompany(env({ TEST_COMPANY: '1' }), fakeDb(answers).db, C, 'X')).toBe(false);
    }
  });

  it('never reads for a name that is not a flag name', async () => {
    const { db, reads } = fakeDb({});
    expect(await featureForCompany(env({ TEST_COMPANY: '1' }), db, C, 'not-a-flag')).toBe(false);
    expect(reads).toEqual([]);
  });
});

describe('featurePartVisible', () => {
  it('shows a part only when the server said it is on', () => {
    const workspace = { data: { features: { on: [], parts: { PRICE_GAP_BOX: ['email'] }, testCompany: true, testCompanies: true } } };
    expect(featurePartVisible(workspace, 'PRICE_GAP_BOX', 'email')).toBe(true);
    expect(featurePartVisible(workspace, 'PRICE_GAP_BOX', 'whatsapp')).toBe(false);
    expect(featurePartVisible({ data: null }, 'PRICE_GAP_BOX', 'email')).toBe(false);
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
