// Server side of light prices (flag AUTOREPLY_LIGHT_PRICES, off by default). Reads run under the caller's RLS; saving
// goes through estim_save_channel_autoreply_price, which only an owner may call. Onboarding writes with service_role
// after estim_apply_onboarding, like the staged auto-reply settings.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AutoReplyChannel } from './channel-autoreply';
import { lightPriceFlagOn, lightPricesFromDraft, lightPricesFromRows, missingPriceGuardSql, priceKindsFromDraft, priceKindsFromRows, type LightPrices, type PriceKind, type PriceKinds } from './autoreply-price';

type Client = SupabaseClient;
type SavedRow = { company_id?: unknown; channel?: unknown; light_prices?: unknown };

export function autoReplyPriceFlagOn(env: Record<string, string | undefined> = process.env): boolean {
  return lightPriceFlagOn(env['AUTOREPLY_LIGHT_PRICES']);
}

/** The company's light prices, or null while the price guard SQL is not applied. */
export async function readLightPrices(db: Client, companyId: string): Promise<LightPrices | null> {
  const res = await db.from('company_autoreply_price').select('channel,light_prices').eq('company_id', companyId);
  if (res.error) {
    if (missingPriceGuardSql(res.error.code)) return null;
    console.error('autoreply-price', { stage: 'read', code: res.error.code });
    throw new Error('Kunde inte läsa AI-inställningarna.');
  }
  return lightPricesFromRows(res.data as SavedRow[]);
}

/** Saves one channel through the owner-only function; the returned row must say exactly what was asked. */
export async function persistLightPrices(db: Client, channel: AutoReplyChannel, lightPrices: boolean): Promise<boolean> {
  const res = await db.rpc('estim_save_channel_autoreply_price', { p_channel: channel, p_light_prices: lightPrices });
  const row = res.data as SavedRow | null;
  if (res.error || !row || row.channel !== channel || row.light_prices !== lightPrices) {
    const code = res.error?.code;
    console.error('autoreply-price', { stage: 'save', code: code ?? 'no-matching-returned-row' });
    if (code && missingPriceGuardSql(code)) throw new Error('Inställningen kräver en databasuppdatering. Kontakta supporten.');
    throw new Error(code === '42501' ? 'Bara ägaren kan ändra AI-inställningarna.' : 'Inställningen kunde inte sparas. Försök igen.');
  }
  return row.light_prices === true;
}

/** The company's price kinds, or null while docs/channels/autoreply-price-kinds.sql is not applied. */
export async function readPriceKinds(db: Client, companyId: string): Promise<PriceKinds | null> {
  const res = await db.from('company_autoreply_price_kinds').select('channel,list_prices,estimates').eq('company_id', companyId);
  if (res.error) {
    if (missingPriceGuardSql(res.error.code)) return null;
    console.error('autoreply-price', { stage: 'read-kinds', code: res.error.code });
    throw new Error('Kunde inte läsa AI-inställningarna.');
  }
  return priceKindsFromRows(res.data as { channel?: unknown; list_prices?: unknown; estimates?: unknown }[]);
}

/** Saves one channel's kinds through the owner-only function; the returned row must say exactly what was asked. */
export async function persistPriceKinds(db: Client, channel: AutoReplyChannel, kind: PriceKind): Promise<PriceKind> {
  const res = await db.rpc('estim_save_channel_autoreply_price_kinds', { p_channel: channel, p_list_prices: kind.listPrices, p_estimates: kind.estimates });
  const row = res.data as { channel?: unknown; list_prices?: unknown; estimates?: unknown } | null;
  if (res.error || !row || row.channel !== channel || row.list_prices !== kind.listPrices || row.estimates !== kind.estimates) {
    const code = res.error?.code;
    console.error('autoreply-price', { stage: 'save-kinds', code: code ?? 'no-matching-returned-row' });
    if (code && missingPriceGuardSql(code)) throw new Error('Inställningen kräver en databasuppdatering. Kontakta supporten.');
    throw new Error(code === '42501' ? 'Bara ägaren kan ändra AI-inställningarna.' : 'Inställningen kunde inte sparas. Försök igen.');
  }
  return { listPrices: kind.listPrices, estimates: kind.estimates };
}

/** Whether the price-kinds table exists, read with the service role; no company data is returned. */
export async function priceKindsTableReady(admin: Client): Promise<boolean> {
  const res = await admin.from('company_autoreply_price_kinds').select('company_id', { head: true, count: 'exact' }).limit(1);
  if (!res.error) return true;
  if (!missingPriceGuardSql(res.error.code)) console.error('autoreply-price', { stage: 'ready-kinds', code: res.error.code });
  return false;
}

/** Whether the table exists, read with the service role; no company data is returned. */
export async function lightPriceTableReady(admin: Client): Promise<boolean> {
  const res = await admin.from('company_autoreply_price').select('company_id', { head: true, count: 'exact' }).limit(1);
  if (!res.error) return true;
  if (!missingPriceGuardSql(res.error.code)) console.error('autoreply-price', { stage: 'ready', code: res.error.code });
  return false;
}

/** After estim_apply_onboarding: writes the staged draft.ai.light_prices. Nothing staged means nothing is read or written. */
export async function applyStagedLightPrices(admin: Client, companyId: string, approver: string, draft: Record<string, unknown>) {
  const ai = draft['ai'];
  const staged = ai && typeof ai === 'object' ? (ai as Record<string, unknown>)['light_prices'] : undefined;
  const stagedKinds = ai && typeof ai === 'object' ? (ai as Record<string, unknown>)['price_kinds'] : undefined;
  if (stagedKinds && typeof stagedKinds === 'object') {
    const kinds = priceKindsFromDraft(stagedKinds);
    const kindRows = (Object.keys(kinds) as AutoReplyChannel[])
      .filter(channel => channel in (stagedKinds as Record<string, unknown>))
      .map(channel => ({ company_id: companyId, channel, list_prices: kinds[channel].listPrices, estimates: kinds[channel].estimates, updated_by: approver, updated_at: new Date().toISOString() }));
    if (kindRows.length) {
      const saved = await admin.from('company_autoreply_price_kinds').upsert(kindRows, { onConflict: 'company_id,channel' });
      if (saved.error) {
        console.error('autoreply-price', { stage: 'onboarding-kinds', code: saved.error.code });
        // Without the table no kind is allowed, so every price stays for a person: the safe default.
        if (!missingPriceGuardSql(saved.error.code)) throw new Error('AI-inställningarna kunde inte tillämpas.');
      }
    }
  }
  if (!staged || typeof staged !== 'object') return;
  const values = lightPricesFromDraft(staged);
  const rows = (Object.keys(values) as AutoReplyChannel[])
    .filter(channel => channel in (staged as Record<string, unknown>))
    .map(channel => ({ company_id: companyId, channel, light_prices: values[channel], updated_by: approver, updated_at: new Date().toISOString() }));
  if (!rows.length) return;
  const res = await admin.from('company_autoreply_price').upsert(rows, { onConflict: 'company_id,channel' });
  if (!res.error) return;
  console.error('autoreply-price', { stage: 'onboarding', code: res.error.code });
  // Without the SQL there is nothing to save to, and every price stays for a person: the safe default.
  if (missingPriceGuardSql(res.error.code)) return;
  throw new Error('AI-inställningarna kunde inte tillämpas.');
}
