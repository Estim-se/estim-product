// WhatsApp onboarding server functions (flag WHATSAPP_ONBOARDING). Everything runs under the signed-in user's own
// client (RLS); the database functions enforce the owner role. phone_number_id is never returned.
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import { maskPhone, requestErrorText, type WhatsAppFailureReason, type WhatsAppRequestStatus, type WhatsAppStatus } from './whatsapp-onboarding';

const enabled = () => process.env['WHATSAPP_ONBOARDING'] === '1';
const ready = () => { if (!enabled()) throw new Error('WhatsApp-anslutning är inte aktiverad.'); };

export const getWhatsAppStatus = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<WhatsAppStatus> => {
    if (!enabled()) return { enabled: false };
    const db = context.supabase;
    const [channel, latest] = await Promise.all([
      db.from('channels').select('id').eq('type', 'wa').limit(1),
      db.from('whatsapp_requests').select('id,status,phone_e164,display_name,failure_reason').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1),
    ]);
    if (channel.error || latest.error) throw new Error('Kunde inte läsa WhatsApp-status.');
    const row = latest.data?.[0];
    return {
      enabled: true,
      connected: (channel.data?.length ?? 0) > 0,
      request: row ? {
        id: row.id,
        status: row.status as WhatsAppRequestStatus,
        phone: maskPhone(row.phone_e164),
        displayName: row.display_name,
        failureReason: (row.failure_reason as WhatsAppFailureReason | null) ?? null,
      } : null,
    };
  });

export const requestWhatsApp = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/), displayName: z.string().trim().min(1).max(60) }).parse(v); })
  .handler(async ({ data, context }) => {
    ready();
    const result = await context.supabase.rpc('estim_request_whatsapp', { phone: data.phone, display_name: data.displayName });
    if (result.error) throw new Error(requestErrorText(result.error.message));
    const { notifyNewRequest } = await import('./whatsapp-admin.server');
    await notifyNewRequest();
    return { ok: true };
  });

export const cancelWhatsAppRequest = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ id: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    ready();
    const result = await context.supabase.rpc('estim_cancel_whatsapp_request', { request_id: data.id });
    if (result.error) throw new Error(requestErrorText(result.error.message));
    return { ok: true };
  });
