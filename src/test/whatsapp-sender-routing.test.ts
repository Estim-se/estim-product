import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deliverWhatsApp, WA_SENDER_MISSING, WA_SENDER_UNCONFIRMED } from '../../supabase/functions/_shared/whatsapp';
import { deliverDocumentReply, resolveWhatsAppSender } from '../../supabase/functions/_shared/document-delivery';

// Two synthetic companies with their own WhatsApp channel and the same customer phone number.
const CHANNELS: Record<string, string> = { 'company-a': '100000000000001', 'company-b': '200000000000002' };
const MESSAGES: Record<string, string> = { 'msg-a': 'company-a', 'msg-b': 'company-b', 'msg-c': 'company-c' };
const SAME_CUSTOMER = '+46 70 123 45 67';

function fakeDb(channels: Record<string, unknown> = CHANNELS, failChannels = false) {
  return { from: (table: string) => {
    const filters: Record<string, unknown> = {};
    const result = () => {
      if (table === 'messages') return { data: { company_id: MESSAGES[String(filters['id'])], thread_id: 't', document_ids: [] }, error: null };
      if (table === 'channels') {
        if (failChannels) return { data: null, error: { code: 'XX000' } };
        const cid = String(filters['company_id']); const id = channels[cid];
        return { data: filters['type'] === 'wa' && id !== undefined ? { company_id: cid, phone_number_id: id } : null, error: null };
      }
      if (table === 'companies') return { data: { settings: [false, false, false, false] }, error: null };
      return { data: [], error: null };
    };
    const b = { select: () => b, eq: (k: string, v: unknown) => { filters[k] = v; return b; }, order: () => b,
      single: async () => result(), maybeSingle: async () => result(), then: (r: (v: unknown) => unknown) => Promise.resolve(result()).then(r) };
    return b;
  } } as unknown as SupabaseClient;
}

// Fake n8n that echoes the sender it was asked to use, as the contract requires.
function echoN8n() {
  const bodies: Record<string, unknown>[] = [];
  const request = vi.fn(async (_u: unknown, o?: RequestInit) => {
    const body = JSON.parse(String(o?.body)); bodies.push(body);
    return Response.json({ ok: true, message_id: `wamid.${bodies.length}`, phone_number_id: body.phone_number_id });
  });
  return { bodies, request };
}

const base = { text: 'Hej', to: SAME_CUSTOMER, target: 'https://n8n.example.test/send', secret: 'test-only', lastCustomerWaAt: new Date().toISOString() };

describe('WhatsApp sender routing per company', () => {
  it('sends each company from its own configured number, even to the same customer phone', async () => {
    const n8n = echoN8n(); vi.stubGlobal('fetch', n8n.request);
    try {
      expect((await deliverDocumentReply(fakeDb(), 'msg-a', base)).sent).toBe(true);
      expect((await deliverDocumentReply(fakeDb(), 'msg-b', base)).sent).toBe(true);
      expect(n8n.bodies.map(b => [b['phone_number_id'], b['to']])).toEqual([
        ['100000000000001', '46701234567'], ['200000000000002', '46701234567']]);
    } finally { vi.unstubAllGlobals(); }
  });
  it('ignores a caller-supplied sender id and uses the message company number', async () => {
    const n8n = echoN8n(); vi.stubGlobal('fetch', n8n.request);
    try {
      await deliverDocumentReply(fakeDb(), 'msg-b', { ...base, phoneNumberId: '100000000000001' });
      expect(n8n.bodies[0]?.['phone_number_id']).toBe('200000000000002');
    } finally { vi.unstubAllGlobals(); }
  });
  it('blocks delivery when the company has no WhatsApp number, never falling back to another company', async () => {
    const n8n = echoN8n(); vi.stubGlobal('fetch', n8n.request);
    try {
      expect(await deliverDocumentReply(fakeDb(), 'msg-c', base)).toEqual({ sent: false, error: WA_SENDER_MISSING, providerId: null });
      expect(n8n.request).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it('blocks invalid configured ids and failed lookups', async () => {
    for (const bad of ['', '  ', '12a4', '+4670']) expect(await resolveWhatsAppSender(fakeDb({ 'company-a': bad }), 'company-a')).toBeNull();
    await expect(resolveWhatsAppSender(fakeDb(CHANNELS, true), 'company-a')).rejects.toThrow();
    expect(await resolveWhatsAppSender(fakeDb(), '')).toBeNull();
  });
  it('does not mark as sent when n8n reports a different or missing sender', async () => {
    const input = { ...base, phoneNumberId: '200000000000002' };
    for (const reply of [{ phone_number_id: '100000000000001' }, {}, { phone_number_id: 200000000000002 }]) {
      const result = await deliverWhatsApp(input, async () => Response.json({ ok: true, message_id: 'wamid.x', ...reply }));
      expect(result).toEqual({ sent: false, uncertain: true, error: WA_SENDER_UNCONFIRMED, providerId: 'wamid.x' });
    }
  });
  it('rejects a manipulated sender id before contacting n8n', async () => {
    const request = vi.fn();
    for (const id of ['1/../2', '123 456', 'abc', undefined]) {
      expect((await deliverWhatsApp({ ...base, ...(id === undefined ? {} : { phoneNumberId: id }) }, request)).error).toBe(WA_SENDER_MISSING);
    }
    expect(request).not.toHaveBeenCalled();
  });
});
