import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { deliverChannel } from './channel-delivery';
import { deliverDocumentReply } from '../../supabase/functions/_shared/document-delivery';
import { runChannelAutoReplyBatch, type ChannelAutoReplyRpc, type ReservedChannelAutoReply } from './channel-autoreply-runtime';
import { channelAutoReplyFlagChannels } from './channel-autoreply-flag.server';

/** Extension RPCs are intentionally isolated from generated types; missing SQL fails the capability check closed. */
export function channelAutoReplyDatabaseRpc(db: SupabaseClient<Database>): ChannelAutoReplyRpc {
  const extensionClient = db as unknown as SupabaseClient;
  return { call: async (name, args) => {
    const result = await extensionClient.rpc(name, args);
    if (result.error) throw new Error('autoreply-database-operation-failed');
    return result.data as unknown;
  } };
}

async function deliverReserved(db: SupabaseClient<Database>, reservation: ReservedChannelAutoReply) {
  const message = await db.from('messages').select('text,channel,delivery_status')
    .eq('id', reservation.messageId).eq('company_id', reservation.companyId).eq('thread_id', reservation.threadId).single();
  const expectedChannel = reservation.channel === 'whatsapp' ? 'wa' : 'email';
  if (message.error || !message.data || message.data.channel !== expectedChannel || message.data.delivery_status !== 'sending') {
    throw new Error('reserved-message-unavailable');
  }
  if (reservation.channel === 'email') {
    const url = process.env['SUPABASE_URL'], internalKey = process.env['INTERNAL_FUNCTION_KEY'];
    if (!url || !internalKey) throw new Error('email-not-connected');
    const delivered = await deliverChannel({ channel: 'email', text: message.data.text, lastCustomerWaAt: null,
      emailTarget: `${url}/functions/v1/email-send`, internalKey, messageId: reservation.messageId });
    return { sent: delivered.sent, providerId: delivered.providerId };
  }
  const thread = await db.from('threads').select('customer_id,last_customer_wa_at')
    .eq('id', reservation.threadId).eq('company_id', reservation.companyId).single();
  if (thread.error || !thread.data) throw new Error('thread-unavailable');
  const customer = await db.from('customers').select('phone')
    .eq('id', thread.data.customer_id).eq('company_id', reservation.companyId).single();
  if (customer.error || !customer.data?.phone) throw new Error('recipient-unavailable');
  const target = process.env['N8N_WA_SEND_URL'], secret = process.env['N8N_SHARED_SECRET'];
  if (!target || !secret) throw new Error('whatsapp-not-connected');
  const delivered = await deliverDocumentReply(db, reservation.messageId, {
    text: message.data.text, lastCustomerWaAt: thread.data.last_customer_wa_at, to: customer.data.phone, target, secret,
  });
  return { sent: delivered.sent, providerId: delivered.providerId };
}

export async function runConfiguredChannelAutoReplies(db: SupabaseClient<Database>) {
  const rpc = channelAutoReplyDatabaseRpc(db);
  const result = await runChannelAutoReplyBatch({
    enabled: () => channelAutoReplyFlagChannels().length > 0,
    channelEnabled: channel => channelAutoReplyFlagChannels().includes(channel),
    now: () => new Date(), rpc, deliver: reserved => deliverReserved(db, reserved),
  });
  // The heartbeat is what lets new AI jobs enter the queue (estim_channel_autoreply_worker_live). Record it only after
  // a run against ready runtime SQL; a failed write keeps the existing automatic send and is not a batch failure.
  if (result.ready) {
    try { await rpc.call('estim_channel_autoreply_heartbeat', {}); }
    catch { console.error('[channel-autoreply-worker]', { code: 'heartbeat-failed' }); }
  }
  return result;
}