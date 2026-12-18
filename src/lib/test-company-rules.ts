// Pure rules and Swedish texts for test companies and the admin page "Tester" (main switch TEST_COMPANY).
// Browser-safe: no server imports.
import { FEATURE_NAME, partLabel, partSecretStates, partTickName, secretState, type FeatureInfo, type SecretState } from '../../supabase/functions/_shared/feature-flag';

export const FEATURE_OFF_MESSAGE = 'Funktionen är inte på för ditt företag.';
export const TEST_COMPANY_OFF_MESSAGE = 'Testföretag är inte påslaget i den här miljön.';
export const TEST_SQL_MISSING_MESSAGE = 'Testföretag är inte förberett i databasen ännu (docs/access/test-companies.sql).';
export const ALREADY_IN_COMPANY_MESSAGE = 'Ditt konto tillhör redan ett företag, även om det är avaktiverat. Gör om ditt eget företag till testföretag under Åtgärder i stället.';
export const OWN_COMPANY_ONLY_MESSAGE = 'Bara ditt eget företag kan göras till testföretag.';
export const UNKNOWN_FEATURE_MESSAGE = 'Funktionen finns inte i listan.';
export const MOMENTS_FAILED_MESSAGE = 'Testföretaget skapades, men arbetsmomenten kunde inte läggas in. Lägg in priser under Inställningar.';
/** The help on the page "Tester": what the secret's values do, then what a pilot company sees. */
export const SECRET_HELP = {
  intro: 'Hemligheten i Lovable → Secrets bestämmer:',
  values: [
    ['test', 'du väljer här vilka företag som får funktionen, alltså ditt testföretag och pilotföretag.'],
    ['live', 'på för alla kunder.'],
    ['off', 'av för alla, vad som än är valt här.'],
  ] as const,
  pilots: 'Pilotföretagen märker inte att de är piloter, de ser bara funktionen.',
};
export const NO_TEST_COMPANY_MESSAGE = 'Du har inget aktivt testföretag. Skapa ett med Nytt testföretag, eller gör ditt eget företag till testföretag under Åtgärder, så kan du bocka i här. Pilotföretag kan du lägga till ändå.';
export const NO_COMPANY_MESSAGE = 'Företaget är avaktiverat eller finns inte längre.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Ogiltig begäran.');
  return input as Record<string, unknown>;
}

export function parseTestCompanyName(input: unknown): { name: string } {
  const name = record(input)['name'];
  if (typeof name !== 'string' || !name.trim() || name.length > 200) throw new Error('Skriv ett företagsnamn (högst 200 tecken).');
  return { name: name.trim() };
}

export function parseTestMark(input: unknown): { companyId: string; test: boolean } {
  const data = record(input);
  if (typeof data['companyId'] !== 'string' || !UUID.test(data['companyId'])) throw new Error('Ogiltigt företag.');
  if (typeof data['test'] !== 'boolean') throw new Error('Ogiltig begäran.');
  return { companyId: data['companyId'], test: data['test'] };
}

/** One row on the page: an on/off flag, or one part of a flag with parts (saved as e.g. PRICE_GAP_BOX_EMAIL). */
export interface PageEntry { name: string; label: string; group: string | null; added: string; state: (env: Record<string, string | undefined>) => SecretState }

export function pageEntries(listed: Record<string, FeatureInfo>): PageEntry[] {
  return Object.entries(listed).flatMap(([flag, info]): PageEntry[] => {
    const group = info.group?.trim() || null;
    if (!info.parts?.length) return [{ name: flag, label: info.label, group, added: info.added, state: env => secretState(env[flag]) }];
    return info.parts.map(part => ({
      name: partTickName(flag, part), label: `${info.label} · ${partLabel(part)}`, group: group ?? info.label, added: info.added,
      state: env => partSecretStates(env[flag], info.parts!)[part] ?? 'off',
    }));
  });
}

/** One listed flag (or one part of a flag with parts) on or off for one company: the admin's own test company or a
 * pilot company. */
export function parseFeatureTick(input: unknown, listed: Record<string, FeatureInfo>): { name: string; on: boolean; companyId: string } {
  const data = record(input);
  const name = data['name'];
  if (typeof name !== 'string' || !FEATURE_NAME.test(name) || !pageEntries(listed).some(entry => entry.name === name)) throw new Error(UNKNOWN_FEATURE_MESSAGE);
  if (typeof data['on'] !== 'boolean') throw new Error('Ogiltig begäran.');
  if (typeof data['companyId'] !== 'string' || !UUID.test(data['companyId'])) throw new Error('Ogiltigt företag.');
  return { name, on: data['on'], companyId: data['companyId'] };
}

/** Maps a database refusal from the test company SQL to a message; null for anything else. */
export function testCompanySqlMessage(error: { code?: string; message?: string } | null | undefined): string | null {
  if (!error) return null;
  if (['42P01', 'PGRST205', 'PGRST202', '42883'].includes(error.code ?? '')) return TEST_SQL_MISSING_MESSAGE;
  if (error.message?.includes('Already a member')) return ALREADY_IN_COMPANY_MESSAGE;
  if (error.message?.includes('No company')) return NO_COMPANY_MESSAGE;
  if (error.message?.includes('Not allowed')) return 'Du saknar behörighet.';
  if (error.message?.includes('Invalid name')) return 'Skriv ett företagsnamn (högst 200 tecken).';
  return null;
}

/** The confirmation before marking one's own company, listing what stays exactly as it is. */
export function convertConfirmText(company: { name: string; members: unknown[]; emailConnections?: { email: string }[] | null }): string {
  const people = company.members.length === 1 ? '1 medlem' : `${company.members.length} medlemmar`;
  const mail = company.emailConnections?.length ? `E-posten ${company.emailConnections.map(c => c.email).join(', ')} är ansluten och fortsätter att ta emot och skicka mejl.` : 'Ingen e-post är ansluten.';
  return `Gör ${company.name} till testföretag? Inget raderas, flyttas eller kopplas från: ${people}, kunder, offerter, priser, inställningar, WhatsApp och e-post blir kvar. ${mail} Funktioner som testas syns för alla medlemmar här. Du kan ta bort markeringen när som helst.`;
}

export type FeatureState = 'live' | 'off' | 'ticked' | 'unticked';
export interface PilotCompany { id: string; name: string; since: string }
/** `state` is the flag in the admin's own test company (or the secret's live/off); `pilots` are the other companies
 * it is on for. */
export interface FeatureTestRow { name: string; label: string; group: string | null; added: string; state: FeatureState; enabledAt: string | null; pilots: PilotCompany[] }
export interface FeatureTick { company_id: string; flag: string; enabled_at: string }

export function featureTestRows(
  listed: Record<string, FeatureInfo>, env: Record<string, string | undefined>, ticks: FeatureTick[],
  ownCompanyId: string | null = null, names: ReadonlyMap<string, string> = new Map(),
): FeatureTestRow[] {
  const own = new Map(ticks.filter(t => t.company_id === ownCompanyId).map(t => [t.flag, t.enabled_at]));
  return pageEntries(listed).map(({ name, label, group, added, state: secretOf }) => {
    const secret: SecretState = secretOf(env);
    const state: FeatureState = secret === 'live' ? 'live' : secret === 'off' ? 'off' : own.has(name) ? 'ticked' : 'unticked';
    const pilots = ticks.filter(t => t.flag === name && t.company_id !== ownCompanyId)
      .map(t => ({ id: t.company_id, name: names.get(t.company_id) ?? 'Okänt företag', since: t.enabled_at }))
      .sort((a, b) => byName(a.name, b.name));
    return { name, label, group, added, state, enabledAt: own.get(name) ?? null, pilots };
  });
}

export interface FeatureEvent { at: string; flag: string; label: string; company: string; enabled: boolean; actor: string }
/** One line of the admin-only history on the page "Tester". */
export function featureEventText(event: FeatureEvent): string {
  return `${event.enabled ? 'På' : 'Av'}: ${event.label} för ${event.company}${event.actor ? `, av ${event.actor}` : ''}`;
}

export type FeatureSort = 'nyast' | 'aldst' | 'namn';
export const FEATURE_SORTS: [FeatureSort, string][] = [['nyast', 'Nyast först'], ['aldst', 'Äldst först'], ['namn', 'A–Ö']];

export const FEATURE_FILTERS = [
  ['all', 'Alla'], ['email', 'E-post'], ['whatsapp', 'WhatsApp'],
  ['shared', 'Gemensamt för kanaler'], ['other', 'Övrigt'],
] as const;
export type FeatureFilter = typeof FEATURE_FILTERS[number][0];

/** Presentation only: channel parts stay separate; plain inbox/price flags affect both channels.
 * CASE_RECEIVE_RETRY is email-only despite having no channel part. Admin and portal flags are separate. */
export function featureArea(row: FeatureTestRow): Exclude<FeatureFilter, 'all'> {
  if (row.name.endsWith('_EMAIL') || row.name === 'CASE_RECEIVE_RETRY') return 'email';
  if (row.name.endsWith('_WHATSAPP')) return 'whatsapp';
  if (['Inkorgen', 'Priser i AI-utkast', 'Notismejl', 'Automatiska svar'].includes(row.group ?? '')) return 'shared';
  return 'other';
}
export function filterFeatureRows(rows: FeatureTestRow[], filter: FeatureFilter): FeatureTestRow[] {
  return filter === 'all' ? rows : rows.filter(row => featureArea(row) === filter);
}

const byName = (a: string, b: string) => a.localeCompare(b, 'sv', { sensitivity: 'base' });
function compare(sort: FeatureSort, a: { added: string; title: string }, b: { added: string; title: string }): number {
  if (sort === 'namn') return byName(a.title, b.title) || a.added.localeCompare(b.added);
  const byDay = sort === 'nyast' ? b.added.localeCompare(a.added) : a.added.localeCompare(b.added);
  return byDay || byName(a.title, b.title);
}

export interface FeatureSection { group: string | null; added: string; rows: FeatureTestRow[] }

/**
 * The page's list: rows matching the search (name, description, group or pilot company), flags of one group under one heading, and everything in the chosen
 * order. A group sorts by its newest flag (oldest when "Äldst först") or by its name; a flag without a group is its
 * own section.
 */
export function featureSections(rows: FeatureTestRow[], sort: FeatureSort, search = ''): FeatureSection[] {
  const needle = search.trim().toLowerCase();
  const shown = needle ? rows.filter(r => [r.name, r.label, r.group ?? '', ...r.pilots.map(p => p.name)].some(text => text.toLowerCase().includes(needle))) : rows;
  const groups = new Map<string, FeatureTestRow[]>();
  const sections: FeatureSection[] = [];
  for (const row of shown) {
    if (!row.group) { sections.push({ group: null, added: row.added, rows: [row] }); continue; }
    const key = row.group.toLowerCase();
    const list = groups.get(key) ?? [];
    if (!list.length) groups.set(key, list);
    list.push(row);
  }
  for (const list of groups.values()) {
    const days = list.map(r => r.added).sort();
    sections.push({ group: list[0]!.group, added: (sort === 'aldst' ? days[0] : days[days.length - 1])!, rows: list });
  }
  for (const section of sections) section.rows.sort((a, b) => compare(sort, { added: a.added, title: a.label }, { added: b.added, title: b.label }));
  const title = (s: FeatureSection) => s.group ?? s.rows[0]!.label;
  return sections.sort((a, b) => compare(sort, { added: a.added, title: title(a) }, { added: b.added, title: title(b) }));
}

export const FEATURE_STATE_TEXT: Record<FeatureState, string> = {
  live: 'Live för alla (Secrets)',
  off: 'Avstängd i Secrets',
  ticked: 'På i ditt testföretag',
  unticked: 'Av',
};
