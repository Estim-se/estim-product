// W1 phase A: the WhatsApp adapter tells an uncertain delivery (the customer may have the message) from a plain
// failure (nothing was sent), so an uncertain one is never presented as "try again". Mocked n8n; no network, no sends.
import { describe, expect, it, vi } from 'vitest';
import { deliverWhatsApp, WA_DELIVERY_UNCERTAIN, WA_NOT_SENT, WA_SENDER_UNCONFIRMED } from '../../supabase/functions/_shared/whatsapp';

const SENDER = '100000000000001';
const input = { text: 'Hej', to: '+46 70 123 45 67', phoneNumberId: SENDER, target: 'https://n8n.example.test/send', secret: 'test-only', lastCustomerWaAt: new Date().toISOString() };
const reply = (body: unknown, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('uncertain WhatsApp deliveries are never "try again"', () => {
  it('a timeout or a network failure after the request left is uncertain', async () => {
    const timeout = async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); };
    const network = async () => { throw new TypeError('fetch failed'); };
    for (const request of [timeout, network])
      expect(await deliverWhatsApp(input, request)).toEqual({ sent: false, uncertain: true, error: WA_DELIVERY_UNCERTAIN, providerId: null });
  });
  it('any error status (4xx and 5xx), an unreadable answer or an answer without Meta\'s id is uncertain', async () => {
    // No n8n contract guarantees that a 4xx means nothing was sent, so a 4xx is uncertain too.
    for (const request of [reply({}, 400), reply({}, 401), reply({}, 403), reply({}, 404), reply({}, 422), reply({}, 429), reply({}, 500), reply({}, 502), reply({}, 504),
      reply('<html>gateway</html>'), reply({ ok: true }), reply({ ok: true, message_id: '' }), reply({ message_id: 'wamid.1' })])
      expect(await deliverWhatsApp(input, request)).toMatchObject({ sent: false, uncertain: true, error: WA_DELIVERY_UNCERTAIN });
  });
  it('an unconfirmed sender stays uncertain and keeps Meta\'s id', async () => {
    expect(await deliverWhatsApp(input, reply({ ok: true, message_id: 'wamid.2', phone_number_id: '200000000000002' })))
      .toEqual({ sent: false, uncertain: true, error: WA_SENDER_UNCONFIRMED, providerId: 'wamid.2' });
  });
});

describe('plain failures: nothing was sent', () => {
  it('only an explicit "not sent" from n8n is a plain failure, whatever the status', async () => {
    for (const status of [200, 400, 422, 500])
      expect(await deliverWhatsApp(input, reply({ ok: false, sent: false, reason: 'meta_rejected' }, status))).toEqual({ sent: false, uncertain: false, error: WA_NOT_SENT, providerId: null });
  });
  it('checks that fail before any request never contact n8n and are plain failures', async () => {
    const request = vi.fn();
    for (const bad of [{ target: 'http://n8n.example.test/send' }, { target: 'not a url' }, { idempotencyKey: 'bad key with spaces' }, { phoneNumberId: 'abc' }, { lastCustomerWaAt: '2020-01-01T00:00:00Z' }])
      expect(await deliverWhatsApp({ ...input, ...bad }, request)).toMatchObject({ sent: false, uncertain: false });
    expect(request).not.toHaveBeenCalled();
  });
  it('an "ok: false" without an explicit "sent: false" is not assumed to be a plain failure', async () => {
    expect(await deliverWhatsApp(input, reply({ ok: false }))).toMatchObject({ sent: false, uncertain: true });
  });
});

describe('a confirmed send and the optional idempotency key', () => {
  it('a confirmed send is sent, not uncertain', async () => {
    expect(await deliverWhatsApp(input, reply({ ok: true, message_id: 'wamid.3', phone_number_id: SENDER })))
      .toEqual({ sent: true, uncertain: false, error: null, providerId: 'wamid.3' });
  });
  it('the idempotency key is sent to n8n as message_id only when a caller supplies it', async () => {
    const bodies: Record<string, unknown>[] = [];
    const request = vi.fn(async (_u: unknown, o?: RequestInit) => { bodies.push(JSON.parse(String(o?.body))); return Response.json({ ok: true, message_id: 'wamid.4', phone_number_id: SENDER }); });
    await deliverWhatsApp(input, request);
    await deliverWhatsApp({ ...input, idempotencyKey: 'a1b2c3d4-0000-4000-8000-000000000001:doc:1' }, request);
    expect(bodies[0]).not.toHaveProperty('message_id');
    expect(bodies[1]).toMatchObject({ message_id: 'a1b2c3d4-0000-4000-8000-000000000001:doc:1', phone_number_id: SENDER, to: '46701234567' });
  });
});
