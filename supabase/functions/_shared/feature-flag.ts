// Feature flags with a test mode (main switch TEST_COMPANY, off by default). Zero dependencies, so the app server,
// the browser and the Edge Functions run the same rules (the same pattern as channel-autoreply-flag.ts).
//
// A new implementation that wants a test mode is listed in FEATURE_FLAGS below and checks its name with
// requireFeature / featureVisible / featureForCompany (see AGENTS.md). Its secret then decides:
//
//   "live" (also "1", "true", "on")  -> on for every company. Set in Lovable → Secrets; the admin page never does it.
//   "off"  (also "0", "false")       -> off for every company, whatever the admin page says (an emergency stop).
//   "test", or not set / ""          -> the admin page "Tester" decides: on in a test company where its platform
//                                       admin ticked it, off everywhere else (other test companies included).
//                                       Off for everyone while TEST_COMPANY is off.
//   anything else                    -> off, so a typo never turns something on.
//
// An implementation that does not want a test mode keeps today's plain on/off secret and is not listed here.
//
// A flag with `channels` is a channel list instead (e.g. PRICE_GAP_BOX). Its secret is read per channel, so every
// combination works, and the page "Tester" gets one box per channel for each company:
//
//   "email,whatsapp"  -> both live for every company          "email"     -> email live, WhatsApp off
//   "email,test"      -> email live, WhatsApp on the page      "whatsapp"  -> WhatsApp live, email off
//   "whatsapp,test"   -> WhatsApp live, email on the page      "off", "0"  -> every channel off
//   "test", not set   -> every channel on the page             "live"      -> every channel live
//
// Unknown words are ignored, so a typo turns nothing on, and the values a channel list had before ("", "off",
// "email", "email,whatsapp") mean what they always meant for companies that are not chosen on the page.

/** The channels a flag can name. Add a new one here (e.g. 'sms') once a feature handles it; the page then offers it
 * for every flag that lists it in `channels`. */
export const CHANNELS = ['email', 'whatsapp'] as const;
export type FeatureChannel = typeof CHANNELS[number];
const CHANNEL_LABELS: Record<FeatureChannel, string> = { email: 'E-post', whatsapp: 'WhatsApp' };

/** One implementation the admin page lists. `added` is the day it was listed (YYYY-MM-DD) and sorts the page;
 * `group` puts several flags of one implementation under one heading; `channels` makes it a channel list. */
export interface FeatureInfo {
  label: string;
  added: string;
  group?: string;
  channels?: readonly FeatureChannel[];
}

// Add new implementations here, e.g.
//   SAMTAL_UPPDRAG: { label: 'Uppdrag från samtal', group: 'Samtal', added: '2026-12-13' },
// The name is also the secret's name, so it must be upper case letters, digits and underscores.
export const FEATURE_FLAGS = {
  // The price box and the price choice (docs: supabase/functions/_shared/AGENTS.md). Read by interpret-request,
  // write-reply, _shared/notify.ts, loadWorkspace and the inbox notice worker.
  PRICE_GAP_BOX: { label: 'Prisrutan: inget AI-utkast när ett pris saknas', group: 'Priser i AI-utkast', added: '2026-12-11', channels: ['email', 'whatsapp'] },
  QUOTE_KEEP_EDITS: { label: 'Prisval: handpriser i offerten behålls', group: 'Priser i AI-utkast', added: '2026-12-11', channels: ['email', 'whatsapp'] },
} as const satisfies Record<string, FeatureInfo>;

type Registry = typeof FEATURE_FLAGS;
/** A listed channel-list flag (with `channels`): read with featureChannelsForCompany / the workspace's channel lists. */
export type ChannelFlag = { [K in keyof Registry]: Registry[K] extends { channels: readonly unknown[] } ? K : never }[keyof Registry] & string;
/** A listed on/off flag: read with requireFeature / featureVisible / featureForCompany. */
export type FeatureFlag = Exclude<keyof Registry & string, ChannelFlag>;
export type SecretState = 'live' | 'off' | 'page';

export const FEATURE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
// Names the module itself uses; never a listed implementation.
const RESERVED = new Set(['TEST_COMPANY']);

export function secretState(value: string | undefined | null): SecretState {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'test') return 'page';
  if (raw === 'live' || raw === '1' || raw === 'true' || raw === 'on') return 'live';
  return 'off';
}

/** The main switch: test companies, the admin page and every tick work only while TEST_COMPANY is on. */
export function testCompaniesOn(value: string | undefined | null): boolean {
  return secretState(value) === 'live';
}

/** The one rule: live is on for all, off for none, and otherwise on only where the flag is ticked. A tick exists
 * only in a test company (it refers to the company's mark), so `ticked` means "ticked in this test company". */
export function flagOn(secret: SecretState, place: { testCompaniesOn: boolean; ticked: boolean }): boolean {
  if (secret !== 'page') return secret === 'live';
  return place.testCompaniesOn && place.ticked;
}

/** The name a channel's choice is saved under on the page, e.g. PRICE_GAP_BOX_EMAIL. */
export function channelTickName(name: string, channel: FeatureChannel): string {
  return `${name}_${channel.toUpperCase()}`;
}

/** A thread's stored channel as a flag channel: "wa" is WhatsApp; a channel no flag can name gives null. */
export function threadChannel(stored: unknown): FeatureChannel | null {
  const value = stored === 'wa' ? 'whatsapp' : stored;
  return (CHANNELS as readonly unknown[]).includes(value) ? value as FeatureChannel : null;
}

export function channelLabel(channel: FeatureChannel): string {
  return CHANNEL_LABELS[channel];
}

/** A channel list secret, read per channel (see the table at the top of the file). */
export function channelSecretStates(value: string | undefined | null, channels: readonly FeatureChannel[]): Record<FeatureChannel, SecretState> {
  const words = (value ?? '').toLowerCase().split(',').map(word => word.trim()).filter(Boolean);
  const states = {} as Record<FeatureChannel, SecretState>;
  const off = words.some(word => word === 'off' || word === '0' || word === 'false');
  for (const channel of channels) {
    states[channel] = off ? 'off'
      : words.includes(channel) || words.includes('live') ? 'live'
      : words.length === 0 || words.includes('test') ? 'page'
      : 'off';
  }
  return states;
}

/** The channels a channel-list flag is on for in one place: the live ones, and those ticked there. */
export function channelsOn(name: string, states: Record<FeatureChannel, SecretState>, place: { testCompaniesOn: boolean; ticked: (tick: string) => boolean }): FeatureChannel[] {
  return (Object.keys(states) as FeatureChannel[])
    .filter(channel => flagOn(states[channel], { testCompaniesOn: place.testCompaniesOn, ticked: place.ticked(channelTickName(name, channel)) }));
}

/** The channels a listed flag names (empty for a plain on/off flag). */
export function flagChannels(name: string, registry: Record<string, FeatureInfo> = FEATURE_FLAGS): readonly FeatureChannel[] {
  return Object.hasOwn(registry, name) ? registry[name]!.channels ?? [] : [];
}

/** Problems with a registry entry (empty when it is fine); a test checks every listed flag. */
export function featureInfoProblems(name: string, info: FeatureInfo): string[] {
  const problems: string[] = [];
  if (!FEATURE_NAME.test(name) || RESERVED.has(name)) problems.push(`${name}: the name must be A-Z, 0-9 and _ and not TEST_COMPANY`);
  if (!info.label.trim()) problems.push(`${name}: label is empty`);
  if (info.group !== undefined && !info.group.trim()) problems.push(`${name}: group is empty`);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(info.added) ? new Date(`${info.added}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== info.added) problems.push(`${name}: added must be a real date YYYY-MM-DD`);
  if (info.channels !== undefined) {
    const known = info.channels.every(channel => (CHANNELS as readonly string[]).includes(channel));
    if (!info.channels.length || !known || new Set(info.channels).size !== info.channels.length) problems.push(`${name}: channels must be distinct names from CHANNELS`);
    for (const channel of info.channels) if (!FEATURE_NAME.test(channelTickName(name, channel))) problems.push(`${name}: ${channelTickName(name, channel)} is too long`);
  }
  return problems;
}

/** Problems across the whole registry: a channel's saved name may not be another flag's name. */
export function registryProblems(registry: Record<string, FeatureInfo>): string[] {
  const problems = Object.entries(registry).flatMap(([name, info]) => featureInfoProblems(name, info));
  for (const [name, info] of Object.entries(registry)) {
    for (const channel of info.channels ?? []) {
      const tick = channelTickName(name, channel);
      if (Object.hasOwn(registry, tick)) problems.push(`${tick} is both a flag and ${name}'s ${channel} choice`);
    }
  }
  return problems;
}

type Result = { data: unknown; error: { code?: string } | null };
interface Query extends PromiseLike<Result> { eq(column: string, value: string): Query; in(column: string, values: string[]): Query; maybeSingle(): PromiseLike<Result> }
/** The part of a Supabase client the check needs (service role in Edge Functions and jobs). */
export interface TableReader { from(table: string): { select(columns: string): Query } }
export type EnvRead = (name: string) => string | undefined;

/**
 * Whether a flag is on for one company, for code that runs with the service role (Edge Functions, jobs, workers):
 * `featureForCompany(name => Deno.env.get(name), db, companyId, 'X')`. Live and off answer without a read, and so does
 * everything while TEST_COMPANY is off; otherwise one read of this company's tick. A failed read or missing SQL
 * counts as off.
 */
export async function featureForCompany(env: EnvRead, db: TableReader, companyId: string, name: string): Promise<boolean> {
  const secret = secretState(env(name));
  if (secret !== 'page') return secret === 'live';
  if (!testCompaniesOn(env('TEST_COMPANY')) || !FEATURE_NAME.test(name)) return false;
  try {
    const tick = await db.from('feature_tests').select('flag').eq('company_id', companyId).eq('flag', name).maybeSingle();
    return !tick.error && flagOn(secret, { testCompaniesOn: true, ticked: Boolean(tick.data) });
  } catch {
    return false;
  }
}

/**
 * The channels a channel-list flag is on for in one company, for the Edge Functions, jobs and workers:
 * `new Set(await featureChannelsForCompany(name => Deno.env.get(name), db, companyId, 'PRICE_GAP_BOX'))`. The live
 * channels answer without a read, and so does everything while TEST_COMPANY is off or no channel is left to the page;
 * otherwise one read of this company's choices. A failed read or missing SQL leaves only the live channels.
 */
export async function featureChannelsForCompany(env: EnvRead, db: unknown, companyId: string, name: string, channels: readonly FeatureChannel[] = flagChannels(name)): Promise<FeatureChannel[]> {
  return (await featureChannelsByCompany(env, db, [companyId], name, channels)).get(companyId) ?? [];
}

/** The same for several companies with one read (the inbox notice worker). */
export async function featureChannelsByCompany(env: EnvRead, db: unknown, companyIds: readonly string[], name: string, channels: readonly FeatureChannel[] = flagChannels(name)): Promise<Map<string, FeatureChannel[]>> {
  const states = channelSecretStates(env(name), channels);
  const main = testCompaniesOn(env('TEST_COMPANY'));
  const live = channelsOn(name, states, { testCompaniesOn: false, ticked: () => false });
  const result = new Map(companyIds.map(id => [id, live]));
  if (!main || !companyIds.length || !Object.values(states).includes('page')) return result;
  try {
    const rows = await (db as TableReader).from('feature_tests').select('company_id,flag').in('company_id', [...companyIds]);
    if (rows.error) return result;
    const ticks = new Set(((rows.data ?? []) as { company_id: string; flag: string }[]).map(row => `${row.company_id}:${row.flag}`));
    for (const id of companyIds) result.set(id, channelsOn(name, states, { testCompaniesOn: true, ticked: tick => ticks.has(`${id}:${tick}`) }));
  } catch {
    // Only the live channels.
  }
  return result;
}
