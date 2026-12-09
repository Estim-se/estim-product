// Light prices server functions (flag AUTOREPLY_LIGHT_PRICES, off by default). Reading runs under the user's own client
// (RLS: only the own company's rows); saving goes through the owner-only estim_save_channel_autoreply_price.
import { createServerFn } from '@tanstack/react-start';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import type { AutoReplyPriceStatus } from './autoreply-price';

const server = () => import('./autoreply-price.server');

/** For the settings page: the company's light prices, or enabled:false when the flag is off or the SQL is missing. */
export const getAutoReplyPrice = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AutoReplyPriceStatus> => {
    const s = await server();
    if (!s.autoReplyPriceFlagOn()) return { enabled: false };
    const member = await context.supabase.from('company_members').select('company_id').eq('user_id', context.userId).maybeSingle();
    if (member.error || !member.data) return { enabled: false };
    const lightPrices = await s.readLightPrices(context.supabase as unknown as SupabaseClient, member.data.company_id);
    return lightPrices ? { enabled: true, lightPrices } : { enabled: false };
  });

/** For both onboarding wizards: one boolean, whether the setting can be offered. No company data. */
export const getAutoReplyPriceAvailable = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async (): Promise<{ enabled: boolean }> => {
    const s = await server();
    if (!s.autoReplyPriceFlagOn()) return { enabled: false };
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    return { enabled: await s.lightPriceTableReady(supabaseAdmin as unknown as SupabaseClient) };
  });

export const saveAutoReplyPrice = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ channel: z.enum(['whatsapp', 'email']), lightPrices: z.boolean() }).strict().parse(v); })
  .handler(async ({ data, context }) => {
    const s = await server();
    if (!s.autoReplyPriceFlagOn()) throw new Error('Inställningen är inte aktiverad.');
    const lightPrices = await s.persistLightPrices(context.supabase as unknown as SupabaseClient, data.channel, data.lightPrices);
    return { ok: true as const, channel: data.channel, lightPrices };
  });
