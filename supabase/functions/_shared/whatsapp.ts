// Runtime-neutral adapter shared by human approval and automatic job delivery.
// phoneNumberId is the sender and must come from the message's own company channel row (resolveWhatsAppSender);
// there is no default sender, and n8n must confirm the sender it actually used before a message counts as sent.
// idempotencyKey (optional): a stable key per outgoing message (or message part), sent to n8n as message_id so n8n
// can refuse to send the same message twice. Callers pass it once n8n supports it (docs/channels/whatsapp-uncertain-delivery.md).
export interface WhatsAppInput {
  text: string; lastCustomerWaAt: string | null; target?: string; secret?: string; to?: string;
  phoneNumberId?: string; documentUrl?: string; documentFilename?: string; idempotencyKey?: string;
}

export const PHONE_NUMBER_ID = /^\d{1,100}$/;
export const WA_SENDER_MISSING = 'WhatsApp-numret saknas eller är ogiltigt för företaget. Inget skickades.';
export const WA_SENDER_UNCONFIRMED = 'WhatsApp-leveransen är osäker: avsändarnumret kunde inte bekräftas. Kontrollera innan du skickar igen.';
export const WA_NOT_SENT = 'WhatsApp-svaret kunde inte skickas. Försök igen.';
export const WA_DELIVERY_UNCERTAIN = 'WhatsApp-leveransen är osäker: svaret kan ha nått kunden. Kontrollera i WhatsApp innan du skickar igen.';
const IDEMPOTENCY_KEY = /^[A-Za-z0-9:_-]{1,200}$/;

// Delivery outcome. uncertain: the request may have reached n8n or Meta (timeout, network error, server error, an
// unreadable or incomplete answer, an unconfirmed sender), so the customer may have the message. It is never "sent"
// and never "try again": a person checks first. Only a refusal before or instead of sending is a plain failure.
// No HTTP status alone proves that nothing was sent: the n8n flow may answer any status after it has called Meta. Only
// an explicit { ok: false, sent: false } from n8n is a plain failure; every other non-success is uncertain.
export type WhatsAppResult = { sent: boolean; uncertain: boolean; error: string | null; providerId: string | null };

export async function deliverWhatsApp(input: WhatsAppInput, request: typeof fetch = fetch): Promise<WhatsAppResult> {
  const fail = (error: string, providerId: string | null = null): WhatsAppResult => ({ sent: false, uncertain: false, error, providerId });
  const unsure = (error: string, providerId: string | null = null): WhatsAppResult => ({ sent: false, uncertain: true, error, providerId });
  if (!input.target) return fail('WhatsApp-utskick är inte kopplat än');
  const sender = input.phoneNumberId?.trim() ?? '';
  if (!PHONE_NUMBER_ID.test(sender)) return fail(WA_SENDER_MISSING);
  const elapsed = Date.now() - new Date(input.lastCustomerWaAt ?? '').getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 24 * 3600000) return fail('WhatsApp-svaret kunde inte skickas: kunden måste skriva igen eftersom mer än 24 timmar har gått.');
  const to = input.to?.replace(/\D/g, '');
  if (!input.secret || !to) return fail('WhatsApp-kanalen eller kundens telefonnummer saknas.');
  let url: URL;
  try { url = new URL(input.target); } catch { return fail(WA_NOT_SENT); }
  if (url.protocol !== 'https:') return fail(WA_NOT_SENT);
  const key = input.idempotencyKey?.trim();
  if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) return fail(WA_NOT_SENT);
  let response: Response;
  try {
    response = await request(input.target, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-estim-secret': input.secret },
      body: JSON.stringify({ phone_number_id: sender, to, text: input.text, ...(key ? { message_id: key } : {}), ...(input.documentUrl && input.documentFilename ? { document_url: input.documentUrl, document_filename: input.documentFilename } : {}) }), signal: AbortSignal.timeout(20000), redirect: 'manual',
    });
  } catch {
    // A timeout or a network failure after the request left: n8n or Meta may already have sent it.
    return unsure(WA_DELIVERY_UNCERTAIN);
  }
  let result: Record<string, unknown> | null = null;
  try { result = await response.json() as Record<string, unknown>; } catch { result = null; }
  if (!response.ok) {
    // Only n8n's explicit "not sent" is a plain failure; any other error status (4xx included) is uncertain.
    if (result?.['ok'] === false && result['sent'] === false) return fail(WA_NOT_SENT);
    return unsure(WA_DELIVERY_UNCERTAIN);
  }
  if (!result) return unsure(WA_DELIVERY_UNCERTAIN);
  const providerId: unknown = result['message_id'];
  if (result['ok'] === false && result['sent'] === false) return fail(WA_NOT_SENT);
  if (result['ok'] !== true || typeof providerId !== 'string' || !providerId.trim()) return unsure(WA_DELIVERY_UNCERTAIN);
  // Meta accepted something, but from an unconfirmed or different sender: never "sent", never retried automatically.
  if (result['phone_number_id'] !== sender) return unsure(WA_SENDER_UNCONFIRMED, providerId);
  return { sent: true, uncertain: false, error: null, providerId };
}
