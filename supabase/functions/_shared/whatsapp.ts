// Runtime-neutral adapter shared by human approval and automatic job delivery.
// phoneNumberId is the sender and must come from the message's own company channel row (resolveWhatsAppSender);
// there is no default sender, and n8n must confirm the sender it actually used before a message counts as sent.
export interface WhatsAppInput {
  text: string; lastCustomerWaAt: string | null; target?: string; secret?: string; to?: string;
  phoneNumberId?: string; documentUrl?: string; documentFilename?: string;
}

export const PHONE_NUMBER_ID = /^\d{1,100}$/;
export const WA_SENDER_MISSING = 'WhatsApp-numret saknas eller är ogiltigt för företaget. Inget skickades.';
export const WA_SENDER_UNCONFIRMED = 'WhatsApp-leveransen är osäker: avsändarnumret kunde inte bekräftas. Kontrollera innan du skickar igen.';

export async function deliverWhatsApp(input: WhatsAppInput, request: typeof fetch = fetch) {
  const fail = (error: string, providerId: string | null = null) => ({ sent: false, error, providerId });
  if (!input.target) return fail('WhatsApp-utskick är inte kopplat än');
  const sender = input.phoneNumberId?.trim() ?? '';
  if (!PHONE_NUMBER_ID.test(sender)) return fail(WA_SENDER_MISSING);
  const elapsed = Date.now() - new Date(input.lastCustomerWaAt ?? '').getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 24 * 3600000) return fail('WhatsApp-svaret kunde inte skickas: kunden måste skriva igen eftersom mer än 24 timmar har gått.');
  const to = input.to?.replace(/\D/g, '');
  if (!input.secret || !to) return fail('WhatsApp-kanalen eller kundens telefonnummer saknas.');
  let result: Record<string, unknown>;
  try {
    if (new URL(input.target).protocol !== 'https:') throw new Error('Invalid URL');
    const response = await request(input.target, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-estim-secret': input.secret },
      body: JSON.stringify({ phone_number_id: sender, to, text: input.text, ...(input.documentUrl && input.documentFilename ? { document_url: input.documentUrl, document_filename: input.documentFilename } : {}) }), signal: AbortSignal.timeout(20000), redirect: 'manual',
    });
    if (!response.ok) throw new Error('Delivery failed');
    result = await response.json();
  } catch { return fail('WhatsApp-svaret kunde inte skickas. Försök igen.'); }
  const providerId: unknown = result?.['message_id'];
  if (result?.['ok'] !== true || typeof providerId !== 'string' || !providerId.trim()) return fail('WhatsApp-svaret kunde inte skickas. Försök igen.');
  // Meta accepted something, but from an unconfirmed or different sender: never "sent", never retried automatically.
  if (result['phone_number_id'] !== sender) return fail(WA_SENDER_UNCONFIRMED, providerId);
  return { sent: true, error: null, providerId };
}
