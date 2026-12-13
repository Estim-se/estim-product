import { describe, expect, it } from 'vitest';
import {
  ALREADY_IN_COMPANY_MESSAGE, NO_TEST_COMPANY_MESSAGE, TEST_SQL_MISSING_MESSAGE, UNKNOWN_FEATURE_MESSAGE, convertConfirmText, featureSections, featureTestRows,
  parseFeatureTick, parseTestCompanyName, parseTestMark, testCompanySqlMessage, type FeatureTestRow,
} from '@/lib/test-company-rules';

// Pure rules for test companies and the admin page "Tester": its list, sorting, groups and search, the inputs the
// server functions accept and the messages they give.

const listed = {
  SAMTAL_UPPDRAG: { label: 'Uppdrag från samtal', group: 'Samtal', added: '2026-12-10' },
  SAMTAL_OFFERT: { label: 'Offert från samtal', group: 'Samtal', added: '2026-12-14' },
  AVTAL: { label: 'Avtalsmallar', added: '2026-12-12' },
  BILDER: { label: 'Bilder i offerten', added: '2026-12-01' },
  ROT: { label: 'ROT-kontroll', group: 'Offert', added: '2026-12-05' },
};

describe('featureTestRows', () => {
  it('gives every listed flag its state: live and off from the secrets, otherwise the tick', () => {
    const rows = featureTestRows(listed, { AVTAL: 'live', BILDER: 'off', ROT: 'typo' }, [{ flag: 'SAMTAL_OFFERT', enabled_at: '2026-12-14T09:00:00Z' }, { flag: 'BILDER', enabled_at: '2026-12-02T09:00:00Z' }]);
    expect(Object.fromEntries(rows.map(r => [r.name, r.state]))).toEqual({ SAMTAL_UPPDRAG: 'unticked', SAMTAL_OFFERT: 'ticked', AVTAL: 'live', BILDER: 'off', ROT: 'off' });
    expect(rows.find(r => r.name === 'SAMTAL_OFFERT')).toMatchObject({ group: 'Samtal', enabledAt: '2026-12-14T09:00:00Z' });
    expect(rows.find(r => r.name === 'AVTAL')?.group).toBeNull();
  });
});

describe('featureSections', () => {
  const rows = featureTestRows(listed, {}, []);
  const outline = (sort: Parameters<typeof featureSections>[1], search?: string) =>
    featureSections(rows, sort, search).map(s => s.group ? `${s.group}: ${s.rows.map(r => r.name).join(', ')}` : s.rows[0]!.name);

  it('puts the flags of one implementation under its group and sorts newest first by the newest flag', () => {
    expect(outline('nyast')).toEqual(['Samtal: SAMTAL_OFFERT, SAMTAL_UPPDRAG', 'AVTAL', 'Offert: ROT', 'BILDER']);
  });

  it('sorts oldest first by each group\'s oldest flag', () => {
    expect(outline('aldst')).toEqual(['BILDER', 'Offert: ROT', 'Samtal: SAMTAL_UPPDRAG, SAMTAL_OFFERT', 'AVTAL']);
  });

  it('sorts A–Ö by group name or, without a group, by the description, Swedish letters last', () => {
    const withÅ = featureTestRows({ ...listed, ANGRA: { label: 'Ångra skick', added: '2026-12-11' } }, {}, []);
    expect(featureSections(withÅ, 'namn').map(s => s.group ?? s.rows[0]!.label))
      .toEqual(['Avtalsmallar', 'Bilder i offerten', 'Offert', 'Samtal', 'Ångra skick']);
    expect(outline('namn')[3]).toBe('Samtal: SAMTAL_OFFERT, SAMTAL_UPPDRAG');
  });

  it('searches names, descriptions and groups, keeping matches in their group', () => {
    expect(outline('nyast', 'samtal')).toEqual(['Samtal: SAMTAL_OFFERT, SAMTAL_UPPDRAG']);
    expect(outline('nyast', 'offert')).toEqual(['Samtal: SAMTAL_OFFERT', 'Offert: ROT', 'BILDER']);
    expect(outline('nyast', '  AVTAL ')).toEqual(['AVTAL']);
    expect(outline('nyast', 'finns inte')).toEqual([]);
  });

  it('groups regardless of case and leaves its input untouched', () => {
    const mixed: FeatureTestRow[] = [
      { name: 'A', label: 'A', group: 'Samtal', added: '2026-12-01', state: 'unticked', enabledAt: null },
      { name: 'B', label: 'B', group: 'samtal', added: '2026-12-02', state: 'unticked', enabledAt: null },
    ];
    const copy = structuredClone(mixed);
    expect(featureSections(mixed, 'nyast')).toHaveLength(1);
    expect(mixed).toEqual(copy);
  });
});

describe('inputs', () => {
  it('accepts a trimmed company name of at most 200 characters', () => {
    expect(parseTestCompanyName({ name: '  Test AB ' })).toEqual({ name: 'Test AB' });
    for (const input of [{ name: '' }, { name: '   ' }, { name: 'x'.repeat(201) }, { name: 3 }, null, []]) expect(() => parseTestCompanyName(input)).toThrow();
  });

  it('accepts a company id and a yes/no for the mark', () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    expect(parseTestMark({ companyId, test: false })).toEqual({ companyId, test: false });
    for (const input of [{ companyId: 'x', test: true }, { companyId, test: 'true' }, { companyId }]) expect(() => parseTestMark(input)).toThrow();
  });

  it('accepts only a listed flag name for a tick', () => {
    expect(parseFeatureTick({ name: 'AVTAL', on: true }, listed)).toEqual({ name: 'AVTAL', on: true });
    for (const name of ['NOT_LISTED', 'avtal', 'TEST_COMPANY', 'constructor', '__proto__', 7]) expect(() => parseFeatureTick({ name, on: true }, listed)).toThrow(UNKNOWN_FEATURE_MESSAGE);
    expect(() => parseFeatureTick({ name: 'AVTAL', on: 1 }, listed)).toThrow('Ogiltig begäran.');
  });
});

describe('messages', () => {
  it('says what went wrong in the test company SQL', () => {
    for (const code of ['42P01', 'PGRST205', 'PGRST202', '42883']) expect(testCompanySqlMessage({ code })).toBe(TEST_SQL_MISSING_MESSAGE);
    expect(testCompanySqlMessage({ code: 'P0001', message: 'Already a member' })).toBe(ALREADY_IN_COMPANY_MESSAGE);
    expect(testCompanySqlMessage({ code: 'P0001', message: 'Not allowed' })).toBe('Du saknar behörighet.');
    expect(testCompanySqlMessage({ code: 'P0001', message: 'No test company' })).toBe(NO_TEST_COMPANY_MESSAGE);
    expect(testCompanySqlMessage({ code: 'XX000', message: 'boom' })).toBeNull();
    expect(testCompanySqlMessage(null)).toBeNull();
  });

  it('lists members and the mailbox in the confirmation and says nothing is removed', () => {
    const text = convertConfirmText({ name: 'Volt El', members: [{}, {}], emailConnections: [{ email: 'info@volt.test' }] });
    expect(text).toContain('Gör Volt El till testföretag?');
    expect(text).toContain('Inget raderas, flyttas eller kopplas från: 2 medlemmar');
    expect(text).toContain('E-posten info@volt.test är ansluten');
    expect(convertConfirmText({ name: 'A', members: [{}], emailConnections: null })).toContain('1 medlem, kunder');
    expect(convertConfirmText({ name: 'A', members: [], emailConnections: [] })).toContain('Ingen e-post är ansluten.');
  });
});
