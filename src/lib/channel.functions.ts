import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { z } from 'zod';
import { assertBoundedInput } from './input-limits';
import { deliverChannel } from './channel-delivery';
import { SAMTAL_TEST_SEND_BLOCKED, samtalTestSendBlocked } from './samtal/test-mode';
import { assertRingQuoteApprovable } from './samtal/ring/quote-approval.server';
import { samtalThreadConfirmed } from './samtal/send-guard.server';
import { deliverDocumentReply } from '../../supabase/functions/_shared/document-delivery';
import { quoteDeliveryEnabled } from './quote-delivery-flag.server';
import { prepareSentQuoteDelivery } from './quote-delivery.server';
import { quotePortalUrl } from './quote-portal';
import { portalAppUrl, quotePortalEnabled } from './quote-portal-flag.server';
import { preparePersonSend } from './send-with-warnings.server';

export const saveWhatsAppChannel = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ phone_number_id: z.string().trim().regex(/^\d{1,100}$/) }).parse(v); })
  .handler(async ({ data, context }) => {
    const member = await context.supabase.from('company_members').select('company_id').eq('user_id', context.userId).single();
    if (!member.data) throw new Error('Inget företag.');
    const saved = await context.supabase.from('channels').upsert({ company_id: member.data.company_id, type: 'wa', phone_number_id: data.phone_number_id }, { onConflict: 'company_id,type' });
    if (saved.error) throw new Error('Kunde inte spara WhatsApp-numret. Kontrollera att det inte används av ett annat företag.');
    return { ok: true };
  });

export const sendMessage = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ id: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    const thread = await db.from('threads').select('company_id,customer_id,last_customer_wa_at,channel').eq('id', data.id).single();
    if (!thread.data) throw new Error('Förfrågan kunde inte läsas.');
    // RLS-readable thread is verified before loading the privileged client.
    const { supabaseAdmin: admin } = await import('@/integrations/supabase/client.server');
    // Ring estim: a voice-note quote with lines still lacking a catalogue price is not approved; the draft stays.
    await assertRingQuoteApprovable(db, admin, thread.data.company_id, data.id);
    // SEND_WITH_WARNINGS: with the part on for the thread's channel a person may also send a draft that waits for review.
    const prepared = await preparePersonSend(db, thread.data.company_id, data.id, thread.data.channel);
    if (prepared.error || !prepared.data) throw new Error('Svaret kunde inte sparas. Försök igen.');
    const [message, customer, fromSamtal] = await Promise.all([
      db.from('messages').select('channel,text,attachments').eq('id', prepared.data).eq('company_id', thread.data.company_id).single(),
      db.from('customers').select('phone').eq('id', thread.data.customer_id).single(),
      // Samtal test mode: a thread confirmed to come from Samtal is not delivered externally. A failed lookup never
      // stops an ordinary email or WhatsApp thread (see samtalThreadConfirmed).
      samtalThreadConfirmed(admin, thread.data.company_id, data.id, thread.data.channel),
    ]);
    const testBlocked = samtalTestSendBlocked(thread.data.company_id, fromSamtal);
    const quoteDeliveryOn = quoteDeliveryEnabled();
    const quotePrepared =
      message.data && !testBlocked && quoteDeliveryOn
        ? await prepareSentQuoteDelivery(admin, {
            companyId: thread.data.company_id,
            threadId: data.id,
            messageId: prepared.data,
            attachments: message.data.attachments,
            channel: message.data.channel ?? '',
          })
        : { ok: true as const, skipped: true };
    const deliver = async (input: Parameters<typeof deliverChannel>[0]) => {
      if (testBlocked) return { sent: false, error: SAMTAL_TEST_SEND_BLOCKED, providerId: null };
      if (!quotePrepared.ok) return { sent: false, error: quotePrepared.error, providerId: null };
      if (input.channel !== 'wa') return deliverChannel(input);
      try { return await deliverDocumentReply(admin, prepared.data, input, { quoteDelivery: quoteDeliveryOn }); }
      catch { return { sent: false, error: 'WhatsApp-svaret eller dokumentet kunde inte skickas. Försök igen.', providerId: null }; }
    };
    const portalUrl =
      quotePortalEnabled() && quotePrepared.ok && quotePrepared.token
        ? quotePortalUrl(portalAppUrl(), quotePrepared.token)
        : null;
    const outgoingText =
      message.data && message.data.channel === 'wa' && portalUrl
        ? `${message.data.text}\n\n${quotePrepared.ok && quotePrepared.prisform === 'fast' ? 'Visa och godkänn offert' : 'Öppna och godkänn prisuppskattning'}: ${portalUrl}`
        : (message.data?.text ?? '');
    const delivered = message.data ? await deliver({ channel: message.data.channel ?? '', text: outgoingText,
      lastCustomerWaAt: thread.data.last_customer_wa_at, messageId: prepared.data,
      ...(portalUrl ? { quotePortalUrl: portalUrl } : {}),
      ...(process.env['SUPABASE_URL'] && process.env['INTERNAL_FUNCTION_KEY'] ? { emailTarget: `${process.env['SUPABASE_URL']}/functions/v1/email-send`, internalKey: process.env['INTERNAL_FUNCTION_KEY'] } : {}),
      ...(process.env['N8N_WA_SEND_URL'] ? { target: process.env['N8N_WA_SEND_URL'] } : {}),
      ...(process.env['N8N_SHARED_SECRET'] ? { secret: process.env['N8N_SHARED_SECRET'] } : {}),
      ...(customer.data?.phone ? { to: customer.data.phone } : {}),
    }) : { sent: false, error: 'Svaret kunde inte läsas. Försök igen.', providerId: null };
    const finished = await admin.rpc('estim_finish_send', { mid: prepared.data, delivered: delivered.sent,
      ...(delivered.error ? { failure: delivered.error } : {}), ...(delivered.providerId ? { provider_id: delivered.providerId } : {}) });
    if (finished.error) throw new Error('Kunde inte spara leveransstatus.');
    const notice = 'notice' in delivered && typeof delivered.notice === 'string' ? delivered.notice : null;
    return { sent: delivered.sent, error: delivered.error, id: prepared.data, ...(notice ? { notice } : {}) };
  });