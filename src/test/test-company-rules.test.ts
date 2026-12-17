import { describe, expect, it } from 'vitest';
import {
  ALREADY_IN_COMPANY_MESSAGE, NO_COMPANY_MESSAGE, TEST_SQL_MISSING_MESSAGE, UNKNOWN_FEATURE_MESSAGE, filterFeatureRows, featureArea, convertConfirmText, featureEventText, featureSections, featureTestRows, pageEntries,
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

const OWN = 'own-test-company', VOLT = 'volt', AMP = 'ampere';
const names = new Map([[OWN, 'Prov AB'], [VOLT, 'Volt El'], [AMP, 'Ampere AB']]);

describe('featureTestRows', () => {
  it('gives every listed flag its state in the admin\'s own test company: live and off from the secrets, otherwise the tick', () => {
    const rows = featureTestRows(listed, { AVTAL: 'live', BILDER: 'off', ROT: 'typo' }, [
      { company_id: OWN, flag: 'SAMTAL_OFFERT', enabled_at: '2026-12-14T09:00:00Z' }, { company_id: OWN, flag: 'BILDER', enabled_at: '2026-12-02T09:00:00Z' },
      { company_id: VOLT, flag: 'SAMTAL_UPPDRAG', enabled_at: '2026-12-11T09:00:00Z' },
    ], OWN, names);
    expect(Object.fromEntries(rows.map(r => [r.name, r.state]))).toEqual({ SAMTAL_UPPDRAG: 'unticked', SAMTAL_OFFERT: 'ticked', AVTAL: 'live', BILDER: 'off', ROT: 'off' });
    expect(rows.find(r => r.name === 'SAMTAL_OFFERT')).toMatchObject({ group: 'Samtal', enabledAt: '2026-12-14T09:00:00Z', pilots: [] });
    expect(rows.find(r => r.name === 'AVTAL')?.group).toBeNull();
  });

  it('lists the other companies a flag is on for as pilots, A–Ö', () => {
    const rows = featureTestRows(listed, {}, [
      { company_id: VOLT, flag: 'AVTAL', enabled_at: '2026-12-11T09:00:00Z' }, { company_id: AMP, flag: 'AVTAL', enabled_at: '2026-12-12T09:00:00Z' },
      { company_id: 'gone', flag: 'AVTAL', enabled_at: '2026-12-12T09:00:00Z' }, { company_id: OWN, flag: 'AVTAL', enabled_at: '2026-12-13T09:00:00Z' },
    ], OWN, names);
    const avtal = rows.find(r => r.name === 'AVTAL')!;
    expect(avtal.state).toBe('ticked');
    expect(avtal.pilots).toEqual([
      { id: AMP, name: 'Ampere AB', since: '2026-12-12T09:00:00Z' }, { id: 'gone', name: 'Okänt företag', since: '2026-12-12T09:00:00Z' },
      { id: VOLT, name: 'Volt El', since: '2026-12-11T09:00:00Z' },
    ]);
  });

  it('treats every tick as a pilot when the admin has no test company', () => {
    const rows = featureTestRows(listed, {}, [{ company_id: VOLT, flag: 'AVTAL', enabled_at: '2026-12-11T09:00:00Z' }], null, names);
    expect(rows.find(r => r.name === 'AVTAL')).toMatchObject({ state: 'unticked', pilots: [{ id: VOLT, name: 'Volt El' }] });
  });
});

describe('pageEntries', () => {
  it('gives a flag with parts one row per part under its group, with the state per part', () => {
    const rows = featureTestRows({ PRICE_GAP_BOX: { label: 'Prisrutan', group: 'Priser i AI-utkast', added: '2026-12-11', parts: ['email', 'whatsapp'] } },
      { PRICE_GAP_BOX: 'email,test' }, [{ company_id: OWN, flag: 'PRICE_GAP_BOX_WHATSAPP', enabled_at: '2026-12-13T09:00:00Z' }], OWN, names);
    expect(rows.map(r => [r.name, r.label, r.group, r.state])).toEqual([
      ['PRICE_GAP_BOX_EMAIL', 'Prisrutan · E-post', 'Priser i AI-utkast', 'live'],
      ['PRICE_GAP_BOX_WHATSAPP', 'Prisrutan · WhatsApp', 'Priser i AI-utkast', 'ticked'],
    ]);
    expect(pageEntries({ X: { label: 'Utan grupp', added: '2026-12-11', parts: ['email'] } })[0]).toMatchObject({ name: 'X_EMAIL', group: 'Utan grupp' });
  });

  it('accepts a part\'s saved name as a choice, and not the flag\'s own name', () => {
    const channelled = { PRICE_GAP_BOX: { label: 'Prisrutan', added: '2026-12-11', parts: ['email', 'whatsapp'] as const } };
    const companyId = '11111111-1111-4111-8111-111111111111';
    expect(parseFeatureTick({ name: 'PRICE_GAP_BOX_WHATSAPP', on: true, companyId }, channelled)).toEqual({ name: 'PRICE_GAP_BOX_WHATSAPP', on: true, companyId });
    expect(() => parseFeatureTick({ name: 'PRICE_GAP_BOX', on: true, companyId }, channelled)).toThrow(UNKNOWN_FEATURE_MESSAGE);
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

  it('also finds a flag by the name of a pilot company', () => {
    const withPilot = featureTestRows(listed, {}, [{ company_id: VOLT, flag: 'BILDER', enabled_at: '2026-12-11T09:00:00Z' }], OWN, names);
    expect(featureSections(withPilot, 'nyast', 'volt').map(s => s.rows.map(r => r.name))).toEqual([['BILDER']]);
  });

  it('searches names, descriptions and groups, keeping matches in their group', () => {
    expect(outline('nyast', 'samtal')).toEqual(['Samtal: SAMTAL_OFFERT, SAMTAL_UPPDRAG']);
    expect(outline('nyast', 'offert')).toEqual(['Samtal: SAMTAL_OFFERT', 'Offert: ROT', 'BILDER']);
    expect(outline('nyast', '  AVTAL ')).toEqual(['AVTAL']);
    expect(outline('nyast', 'finns inte')).toEqual([]);
  });

  it('groups regardless of case and leaves its input untouched', () => {
    const mixed: FeatureTestRow[] = [
      { name: 'A', label: 'A', group: 'Samtal', added: '2026-12-01', state: 'unticked', enabledAt: null, pilots: [] },
      { name: 'B', label: 'B', group: 'samtal', added: '2026-12-02', state: 'unticked', enabledAt: null, pilots: [] },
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

  it('accepts only a listed flag name and a company id for a choice', () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    expect(parseFeatureTick({ name: 'AVTAL', on: true, companyId }, listed)).toEqual({ name: 'AVTAL', on: true, companyId });
    for (const name of ['NOT_LISTED', 'avtal', 'TEST_COMPANY', 'constructor', '__proto__', 7]) expect(() => parseFeatureTick({ name, on: true, companyId }, listed)).toThrow(UNKNOWN_FEATURE_MESSAGE);
    expect(() => parseFeatureTick({ name: 'AVTAL', on: 1, companyId }, listed)).toThrow('Ogiltig begäran.');
    for (const id of [undefined, 'x', 7]) expect(() => parseFeatureTick({ name: 'AVTAL', on: true, companyId: id }, listed)).toThrow('Ogiltigt företag.');
  });
});

describe('messages', () => {
  it('says what went wrong in the test company SQL', () => {
    for (const code of ['42P01', 'PGRST205', 'PGRST202', '42883']) expect(testCompanySqlMessage({ code })).toBe(TEST_SQL_MISSING_MESSAGE);
    expect(testCompanySqlMessage({ code: 'P0001', message: 'Already a member' })).toBe(ALREADY_IN_COMPANY_MESSAGE);
    expect(testCompanySqlMessage({ code: 'P0001', message: 'Not allowed' })).toBe('Du saknar behörighet.');
    expect(testCompanySqlMessage({ code: 'P0001', message: 'No company' })).toBe(NO_COMPANY_MESSAGE);
    expect(testCompanySqlMessage({ code: 'XX000', message: 'boom' })).toBeNull();
    expect(testCompanySqlMessage(null)).toBeNull();
  });

  it('words one line of the admin history', () => {
    expect(featureEventText({ at: '', flag: 'AVTAL', label: 'Avtalsmallar', company: 'Volt El', enabled: true, actor: 'Dennis' })).toBe('På: Avtalsmallar för Volt El, av Dennis');
    expect(featureEventText({ at: '', flag: 'AVTAL', label: 'Avtalsmallar', company: 'Volt El', enabled: false, actor: '' })).toBe('Av: Avtalsmallar för Volt El');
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

describe('channel presentation filters', () => {
  const rows = featureTestRows({
    QUESTION_LIST: { label: 'Frågor', group: 'Priser i AI-utkast', added: '2026-12-17', parts: ['email', 'whatsapp'] },
    LOOK_FIXES: { label: 'Utseende', group: 'Inkorgen', added: '2026-12-17', parts: ['top_cards'] },
    CASE_RECEIVE_RETRY: { label: 'Omförsök', group: 'Inkorgen', added: '2026-12-17' },
    PORTAL_THANKS: { label: 'Tack', group: 'Kundportalen', added: '2026-12-17' },
    SUPPORT_MODE: { label: 'Support', group: 'Administration', added: '2026-12-17' },
  }, {}, []);
  it('keeps email-only retries out of WhatsApp and separates channel parts', () => {
    expect(filterFeatureRows(rows, 'email').map(r => r.name)).toEqual(['QUESTION_LIST_EMAIL', 'CASE_RECEIVE_RETRY']);
    expect(filterFeatureRows(rows, 'whatsapp').map(r => r.name)).toEqual(['QUESTION_LIST_WHATSAPP']);
  });
  it('separates shared presentation from administration and portal changes', () => {
    expect(filterFeatureRows(rows, 'shared').map(r => r.name)).toEqual(['LOOK_FIXES_TOP_CARDS']);
    expect(filterFeatureRows(rows, 'other').map(r => r.name)).toEqual(['PORTAL_THANKS', 'SUPPORT_MODE']);
    expect(filterFeatureRows(rows, 'all')).toEqual(rows);
    expect(featureArea(rows.find(r => r.name === 'CASE_RECEIVE_RETRY')!)).toBe('email');
  });
});
