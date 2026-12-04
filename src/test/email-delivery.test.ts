import { describe, it, expect, vi } from 'vitest';
import { deliverChannel } from '@/lib/channel-delivery';
import { parseUnipileErrorType, sendFailureReason, UnipileSendError } from '../../supabase/functions/_shared/email-send-error';
import { renderHtml, renderHtmlWithQuote } from '../../supabase/functions/_shared/mail-format';

const email = { channel: 'email', text: 'Hej', lastCustomerWaAt: null, messageId: '11111111-2222-3333-4444-555555555555', emailTarget: 'https://project.example.test/functions/v1/email-send', internalKey: 'x'.repeat(40) };
describe('e-mail delivery through the connected mailbox', () => {
  it('keeps e-mail save-only when delivery is not configured (unchanged behaviour)', async () => {
    const request = vi.fn();
    const { emailTarget, internalKey, ...plain } = email;
    expect((await deliverChannel(plain, request)).sent).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
  it('posts only the message id with the internal key and keeps the provider id', async () => {
    const request = vi.fn(async (_url: Parameters<typeof fetch>[0], _options?: RequestInit) => Response.json({ ok: true, provider_message_id: 'nylas-1' }));
    const result = await deliverChannel(email, request);
    expect(result).toEqual({ sent: true, error: null, providerId: 'nylas-1' });
    const options = request.mock.calls[0]?.[1];
    expect(JSON.parse(String(options?.body))).toEqual({ message_id: email.messageId });
    expect((options?.headers as Record<string, string>)['x-internal-key']).toBe(email.internalKey);
  });
  it('treats a skipped delivery (nothing to send) as before', async () => {
    expect((await deliverChannel(email, async () => Response.json({ ok: true, skipped: true }))).sent).toBe(true);
  });
  it('does not mark a missing mailbox as sent and says what to do', async () => {
    const result = await deliverChannel(email, async () => Response.json({ ok: false, reason: 'mailbox_not_connected' }));
    expect(result.sent).toBe(false);
    expect(result.error).toContain('Anslut e-post');
  });
  it('explains permanent mailbox, recipient, and provider rejection failures instead of asking to retry', async () => {
    const reconnect = await deliverChannel(email, async () => Response.json({ ok: false, reason: 'mailbox_reconnect_required' }));
    expect(reconnect.sent).toBe(false);
    expect(reconnect.error).toContain('Koppla från och anslut e-post igen');
    expect(reconnect.error).not.toContain('Försök igen');

    const missingRecipient = await deliverChannel(email, async () => Response.json({ ok: false, reason: 'no_recipient' }));
    expect(missingRecipient.sent).toBe(false);
    expect(missingRecipient.error).toContain('e-postadress');
    expect(missingRecipient.error).not.toContain('Försök igen');

    const rejected = await deliverChannel(email, async () => Response.json({ ok: false, reason: 'send_rejected' }));
    expect(rejected.sent).toBe(false);
    expect(rejected.error).toContain('avvisade');
    expect(rejected.error).not.toContain('Försök igen');
  });
  it('parses only safe Unipile error types, classifies failures, and escapes fallback quotes', () => {
    expect(parseUnipileErrorType({ type: 'provider/resource_not_found' })).toBe('provider/resource_not_found');
    expect(parseUnipileErrorType({ type: 'api/resource_not_found' })).toBe('api/resource_not_found');
    expect(parseUnipileErrorType({ type: 'Error for kund@example.com' })).toBeNull();

    const accountGone = new UnipileSendError(404, 'api/resource_not_found');
    expect(accountGone.message).toBe('unipile_send_404:api/resource_not_found');
    expect(sendFailureReason(accountGone)).toBe('mailbox_reconnect_required');
    expect(sendFailureReason(new UnipileSendError(401, 'errors/expired_credentials'))).toBe('mailbox_reconnect_required');
    expect(sendFailureReason(new UnipileSendError(400, 'errors/invalid_parameters'))).toBe('send_rejected');
    expect(sendFailureReason(new UnipileSendError(502, 'errors/provider_error'))).toBe('send_failed');
    expect(sendFailureReason(new Error('network'))).toBe('send_failed');

    expect(renderHtmlWithQuote('Hej', '   ')).toBe(renderHtml('Hej'));
    const withQuote = renderHtmlWithQuote('Vi kommer imorgon.', 'Behöver hjälp med <b>uttag</b>.');
    expect(withQuote).toContain('--- Ursprungligt meddelande ---');
    expect(withQuote).toContain('&lt;b&gt;uttag&lt;/b&gt;');
    expect(withQuote).not.toContain('<b>');
  });
  it('does not mark provider failures or odd answers as sent', async () => {
    expect((await deliverChannel(email, async () => new Response('', { status: 500 }))).sent).toBe(false);
    expect((await deliverChannel(email, async () => Response.json({ ok: true }))).sent).toBe(false);
    expect((await deliverChannel(email, async () => { throw new Error('network'); })).sent).toBe(false);
  });
  it('refuses a non-https target', async () => {
    const request = vi.fn();
    expect((await deliverChannel({ ...email, emailTarget: 'http://insecure.example.test' }, request)).sent).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});
