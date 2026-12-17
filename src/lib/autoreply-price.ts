// Light prices for automatic replies (server flag AUTOREPLY_LIGHT_PRICES, off by default; the rule and the table come
// from docs/channels/autoreply-price-guard.sql). Browser-safe and pure. Without a row a channel has light prices off,
// and the database then never sends a reply with a price automatically; this module only lets the owner turn it on.
import type { AutoReplyChannel } from './channel-autoreply';

export type LightPrices = Record<AutoReplyChannel, boolean>;
/** Price kinds (docs/channels/autoreply-price-kinds.sql): what the heading switch lets through. A final quote never is. */
export type PriceKind = { listPrices: boolean; estimates: boolean };
export type PriceKinds = Record<AutoReplyChannel, PriceKind>;
/** `kinds` is present only once the price-kinds SQL is applied; without it the heading switch works as before. */
export type AutoReplyPriceStatus = { enabled: false } | { enabled: true; lightPrices: LightPrices; kinds?: PriceKinds };

export const LIGHT_PRICE_CHANNELS: readonly AutoReplyChannel[] = ['whatsapp', 'email'];
export const NO_LIGHT_PRICES: LightPrices = { whatsapp: false, email: false };
export const NO_PRICE_KIND: PriceKind = { listPrices: false, estimates: false };
export const NO_PRICE_KINDS: PriceKinds = { whatsapp: NO_PRICE_KIND, email: NO_PRICE_KIND };

export const PRICE_KIND_TEXTS = {
  info: 'Avstängt blir ett svar med pris alltid ett utkast som du godkänner. Påslaget väljer du nedan vad som får skickas, och bara när AI:n är säker: allt finns i prislistan, ingen mängd är antagen och jobbet har inget högriskmoment. En slutgiltig offert skickar du alltid själv.',
  listPrices: { toggle: 'Priser ur prislistan', info: 'Kunden frågar vad något kostar och får priset ur din prislista i svaret, utan offert.' },
  estimates: { toggle: 'Prisuppskattning med offert', info: 'Svaret får bifoga en prisuppskattning som inte är slutgiltig. En slutgiltig offert skickas aldrig automatiskt.' },
  label: (key: keyof PriceKind, channel: AutoReplyChannel) => `${key === 'listPrices' ? 'Priser ur prislistan' : 'Prisuppskattning med offert'} (${channel === 'whatsapp' ? 'WhatsApp' : 'Mejl'})`,
} as const;

export const LIGHT_PRICE_TEXTS = {
  toggle: 'AI får skicka enkla priser själv',
  info: 'Avstängt blir ett svar med pris alltid ett utkast som du godkänner. Påslaget skickas priset bara när AI:n är säker: allt finns i prislistan, ingen mängd är antagen och jobbet har inget högriskmoment. Svar utan pris påverkas inte, och ett osäkert svar skickas aldrig själv.',
  label: (channel: AutoReplyChannel) => `AI får skicka enkla priser själv (${channel === 'whatsapp' ? 'WhatsApp' : 'Mejl'})`,
} as const;

export function lightPriceFlagOn(value: string | undefined | null): boolean {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

/** Table, function or column missing because the price guard SQL is not applied yet. */
export const missingPriceGuardSql = (code: string | undefined) =>
  code === '42P01' || code === 'PGRST205' || code === 'PGRST202' || code === '42883' || code === '42703' || code === 'PGRST204';

const isChannel = (value: unknown): value is AutoReplyChannel => value === 'whatsapp' || value === 'email';

/** Rows of company_autoreply_price; a channel without a row is off. */
export function lightPricesFromRows(rows: readonly { channel?: unknown; light_prices?: unknown }[] | null | undefined): LightPrices {
  const result = { ...NO_LIGHT_PRICES };
  for (const row of rows ?? []) if (isChannel(row.channel)) result[row.channel] = row.light_prices === true;
  return result;
}

/** Onboarding draft.ai.light_prices; anything else is off. */
export function lightPricesFromDraft(raw: unknown): LightPrices {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return { whatsapp: value['whatsapp'] === true, email: value['email'] === true };
}

export function changedLightPriceChannels(before: LightPrices, after: LightPrices): AutoReplyChannel[] {
  return LIGHT_PRICE_CHANNELS.filter(channel => before[channel] !== after[channel]);
}

/** Rows of company_autoreply_price_kinds; a channel without a row has both kinds off. */
export function priceKindsFromRows(rows: readonly { channel?: unknown; list_prices?: unknown; estimates?: unknown }[] | null | undefined): PriceKinds {
  const result: PriceKinds = { ...NO_PRICE_KINDS };
  for (const row of rows ?? []) if (isChannel(row.channel)) result[row.channel] = { listPrices: row.list_prices === true, estimates: row.estimates === true };
  return result;
}

/** Onboarding draft.ai.price_kinds; anything else is off. */
export function priceKindsFromDraft(raw: unknown): PriceKinds {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const kind = (v: unknown): PriceKind => {
    const o = v && typeof v === 'object' ? v as Record<string, unknown> : {};
    return { listPrices: o['list_prices'] === true, estimates: o['estimates'] === true };
  };
  return { whatsapp: kind(value['whatsapp']), email: kind(value['email']) };
}

export const priceKindsToDraft = (kinds: PriceKinds, channels: readonly AutoReplyChannel[] = LIGHT_PRICE_CHANNELS) =>
  Object.fromEntries(channels.map(c => [c, { list_prices: kinds[c].listPrices, estimates: kinds[c].estimates }]));

export function changedPriceKindChannels(before: PriceKinds, after: PriceKinds): AutoReplyChannel[] {
  return LIGHT_PRICE_CHANNELS.filter(c => before[c].listPrices !== after[c].listPrices || before[c].estimates !== after[c].estimates);
}
