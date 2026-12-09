import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { changedLightPriceChannels, lightPriceFlagOn, lightPricesFromDraft, lightPricesFromRows, NO_LIGHT_PRICES } from '@/lib/autoreply-price';
import { applyStagedLightPrices, autoReplyPriceFlagOn, lightPriceTableReady, persistLightPrices, readLightPrices } from '@/lib/autoreply-price.server';
import { parseStep } from '@/lib/onboarding';

// Light prices (flag AUTOREPLY_LIGHT_PRICES, off by default). The rule itself is proven on the real SQL in
// autoreply-price-guard-sql.test.ts; this file covers reading, saving and onboarding around it.

function rpcDb(answer: { data: unknown; code?: string }) {
  const rpc = vi.fn(async () => ({ data: answer.data, error: answer.code ? { code: answer.code } : null }));
  return { db: { rpc } as unknown as SupabaseClient, rpc };
}
function readDb(answer: { data: unknown; code?: string }) {
  const eq = vi.fn(async () => ({ data: answer.data, error: answer.code ? { code: answer.code } : null }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { db: { from } as unknown as SupabaseClient, from, select, eq };
}
function upsertDb(code?: string) {
  const upsert = vi.fn(async () => ({ data: null, error: code ? { code } : null }));
  const from = vi.fn(() => ({ upsert }));
  return { db: { from } as unknown as SupabaseClient, from, upsert };
}

describe('light prices: the flag and the stored values', () => {
  it('is off unless the flag says true or 1', () => {
    expect(autoReplyPriceFlagOn({})).toBe(false);
    expect(autoReplyPriceFlagOn({ AUTOREPLY_LIGHT_PRICES: 'false' })).toBe(false);
    expect(autoReplyPriceFlagOn({ AUTOREPLY_LIGHT_PRICES: 'yes' })).toBe(false);
    expect(autoReplyPriceFlagOn({ AUTOREPLY_LIGHT_PRICES: ' TRUE ' })).toBe(true);
    expect(lightPriceFlagOn('1')).toBe(true);
  });
  it('a channel without a row, or with anything but true, is off', () => {
    expect(lightPricesFromRows(null)).toEqual(NO_LIGHT_PRICES);
    expect(lightPricesFromRows([{ channel: 'email', light_prices: true }])).toEqual({ whatsapp: false, email: true });
    expect(lightPricesFromRows([{ channel: 'whatsapp', light_prices: 'true' }, { channel: 'sms', light_prices: true }])).toEqual(NO_LIGHT_PRICES);
    expect(lightPricesFromDraft({ whatsapp: true, email: 1 })).toEqual({ whatsapp: true, email: false });
    expect(lightPricesFromDraft(undefined)).toEqual(NO_LIGHT_PRICES);
  });
  it('lists only the channels that changed', () => {
    expect(changedLightPriceChannels(NO_LIGHT_PRICES, { whatsapp: false, email: true })).toEqual(['email']);
    expect(changedLightPriceChannels(NO_LIGHT_PRICES, NO_LIGHT_PRICES)).toEqual([]);
  });
});

describe('light prices: reading and saving', () => {
  it('reads the company rows under RLS and reports a missing table as not available', async () => {
    const ok = readDb({ data: [{ channel: 'whatsapp', light_prices: true }] });
    expect(await readLightPrices(ok.db, 'company-a')).toEqual({ whatsapp: true, email: false });
    expect(ok.from).toHaveBeenCalledWith('company_autoreply_price');
    expect(ok.eq).toHaveBeenCalledWith('company_id', 'company-a');
    expect(await readLightPrices(readDb({ data: null, code: '42P01' }).db, 'company-a')).toBeNull();
    expect(await readLightPrices(readDb({ data: null, code: 'PGRST205' }).db, 'company-a')).toBeNull();
    await expect(readLightPrices(readDb({ data: null, code: '57014' }).db, 'company-a')).rejects.toThrow('Kunde inte läsa');
  });
  it('saves through the owner-only function and accepts only the returned row', async () => {
    const f = rpcDb({ data: { company_id: 'company-a', channel: 'email', light_prices: true } });
    expect(await persistLightPrices(f.db, 'email', true)).toBe(true);
    expect(f.rpc).toHaveBeenCalledWith('estim_save_channel_autoreply_price', { p_channel: 'email', p_light_prices: true });
  });
  it('never claims success it did not get', async () => {
    await expect(persistLightPrices(rpcDb({ data: null }).db, 'email', true)).rejects.toThrow('kunde inte sparas');
    await expect(persistLightPrices(rpcDb({ data: { channel: 'whatsapp', light_prices: true } }).db, 'email', true)).rejects.toThrow('kunde inte sparas');
    await expect(persistLightPrices(rpcDb({ data: { channel: 'email', light_prices: false } }).db, 'email', true)).rejects.toThrow('kunde inte sparas');
    await expect(persistLightPrices(rpcDb({ data: null, code: '42501' }).db, 'email', true)).rejects.toThrow('Bara ägaren');
    await expect(persistLightPrices(rpcDb({ data: null, code: 'PGRST202' }).db, 'email', true)).rejects.toThrow('databasuppdatering');
  });
  it('the wizards offer the setting only when the table exists', async () => {
    const head = (code?: string) => {
      const limit = vi.fn(async () => ({ data: null, error: code ? { code } : null }));
      return { from: vi.fn(() => ({ select: vi.fn(() => ({ limit })) })) } as unknown as SupabaseClient;
    };
    expect(await lightPriceTableReady(head())).toBe(true);
    expect(await lightPriceTableReady(head('42P01'))).toBe(false);
    expect(await lightPriceTableReady(head('57014'))).toBe(false);
  });
});

describe('light prices: onboarding', () => {
  it('the ai step accepts light prices per channel, and drafts without them still parse', () => {
    expect(parseStep('ai', { send_documents: true }).values).toEqual({ send_documents: true });
    expect(parseStep('ai', { send_documents: true, light_prices: { email: true } }).values).toEqual({ send_documents: true, light_prices: { email: true } });
    expect(() => parseStep('ai', { send_documents: true, light_prices: { sms: true } })).toThrow();
    expect(() => parseStep('ai', { send_documents: true, light_prices: { email: 'yes' } })).toThrow();
  });
  it('nothing staged means nothing is read or written', async () => {
    const f = upsertDb();
    await applyStagedLightPrices(f.db, 'company-a', 'user-1', { ai: { send_documents: true } });
    await applyStagedLightPrices(f.db, 'company-a', 'user-1', {});
    await applyStagedLightPrices(f.db, 'company-a', 'user-1', { ai: { light_prices: {} } });
    expect(f.from).not.toHaveBeenCalled();
  });
  it('writes only the staged channels, for the company being applied', async () => {
    const f = upsertDb();
    await applyStagedLightPrices(f.db, 'company-a', 'user-1', { ai: { light_prices: { email: true } } });
    expect(f.from).toHaveBeenCalledWith('company_autoreply_price');
    expect(f.upsert).toHaveBeenCalledWith([expect.objectContaining({ company_id: 'company-a', channel: 'email', light_prices: true, updated_by: 'user-1' })], { onConflict: 'company_id,channel' });
  });
  it('without the SQL every price stays for a person; any other failure is raised', async () => {
    await expect(applyStagedLightPrices(upsertDb('42P01').db, 'company-a', 'user-1', { ai: { light_prices: { whatsapp: true } } })).resolves.toBeUndefined();
    await expect(applyStagedLightPrices(upsertDb('23503').db, 'company-a', 'user-1', { ai: { light_prices: { whatsapp: true } } })).rejects.toThrow('kunde inte tillämpas');
  });
});
