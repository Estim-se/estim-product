// Platform-admin WhatsApp connection handling (flag WHATSAPP_ONBOARDING). The platform role is checked on the
// user's own client before the service-role client is loaded; every action writes an audit event.
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

const enabled = () => process.env['WHATSAPP_ONBOARDING'] === '1';
const uuid = z.string().uuid();
const reasons = z.enum(['number_in_whatsapp_app', 'code_not_received', 'display_name_rejected', 'other']);

async function adminClient(context: { supabase: Parameters<typeof import('./whatsapp-admin.server').requirePlatformAdmin>[0]; userId: string }) {
  if (!enabled()) throw new Error('WhatsApp-anslutning är inte aktiverad.');
  const server = await import('./whatsapp-admin.server');
  await server.requirePlatformAdmin(context.supabase, context.userId);
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  return { server, admin: supabaseAdmin };
}

export const loadWhatsAppAdmin = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ companyIds: z.array(uuid).max(500) }).parse(v); })
  .handler(async ({ data, context }) => {
    if (!enabled()) return { enabled: false as const };
    const { server, admin } = await adminClient(context);
    const [requests, companies] = await Promise.all([server.listOpenRequests(admin), server.companyWhatsApp(admin, data.companyIds)]);
    return { enabled: true as const, requests, companies };
  });

export const manageWhatsAppRequest = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('in_progress'), id: uuid }),
      z.object({ kind: z.literal('failed'), id: uuid, reason: reasons, note: z.string().trim().max(200).optional() }),
      z.object({ kind: z.literal('cancelled'), id: uuid, note: z.string().trim().max(200).optional() }),
      z.object({ kind: z.literal('connect'), companyId: uuid, phoneNumberId: z.string().trim().regex(/^\d{1,100}$/), requestId: uuid.optional() }),
    ]).parse(v);
  })
  .handler(async ({ data, context }) => {
    const { server, admin } = await adminClient(context);
    if (data.kind === 'in_progress') await server.markInProgress(admin, context.userId, data.id);
    else if (data.kind === 'failed') await server.markFailed(admin, context.userId, data.id, data.reason, data.note);
    else if (data.kind === 'cancelled') await server.markCancelled(admin, context.userId, data.id, data.note);
    else await server.connectNumber(admin, context.userId, data);
    return { ok: true };
  });
