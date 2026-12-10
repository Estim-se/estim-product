import { describe, it, expect, vi } from 'vitest';
import { deliverChannel } from '@/lib/channel-delivery';
import { parseUnipileErrorType, sendFailureReason, UnipileSendError } from '../../supabase/functions/_shared/email-send-error';
import { renderHtml, renderHtmlWithQuote } from '../../supabase/functions/_shared/mail-format';
import { draftWithNewAddress, earlierQuoteLine, earlierQuoteStillCurrent, mailboxChanged, mailboxChangeReplyEnabled, mentionsQuote, NEW_ADDRESS_NOTE, newMailReplyText, normalizeMailbox, quotedContext, retryAsNewMail, SENT_AS_NEW_NOTICE, withNewAddressNote } from '../../supabase/functions/_shared/mailbox-change-reply';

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

describe('reply after the company changed mailbox (MAILBOX_CHANGE_REPLY)', () => {
  it('is on only for the exact value true', () => {
    expect(mailboxChangeReplyEnabled('true')).toBe(true);
    for (const v of [undefined, null, '', '1', 'TRUE', 'false']) expect(mailboxChangeReplyEnabled(v)).toBe(false);
  });
  it('sends as a new mail only when the provider refused the thread link of a threaded reply', () => {
    expect(retryAsNewMail(400, 'provider/invalid_parameters', true)).toBe(true);
    expect(retryAsNewMail(400, 'provider/invalid_parameters', false)).toBe(false);
    expect(retryAsNewMail(400, 'errors/invalid_recipient', true)).toBe(false);
    expect(retryAsNewMail(400, null, true)).toBe(false);
    expect(retryAsNewMail(422, 'provider/invalid_parameters', true)).toBe(false);
    expect(retryAsNewMail(502, 'provider/invalid_parameters', true)).toBe(false);
  });
  it('tells the customer about the new address before the reply text', () => {
    expect(withNewAddressNote('Vi kommer imorgon.')).toBe(`${NEW_ADDRESS_NOTE}\n\nVi kommer imorgon.`);
    expect(NEW_ADDRESS_NOTE).toContain('ny e-postadress');
  });
  it('tells the person who approved it that the reply went out as a new mail', async () => {
    const asNew = await deliverChannel(email, async () => Response.json({ ok: true, provider_message_id: 'm-1', sent_as_new: true }));
    expect(asNew).toEqual({ sent: true, error: null, providerId: 'm-1', notice: SENT_AS_NEW_NOTICE });
    const threaded = await deliverChannel(email, async () => Response.json({ ok: true, provider_message_id: 'm-2' }));
    expect(threaded).toEqual({ sent: true, error: null, providerId: 'm-2' });
  });
  it('names the quote the customer already got, and says it is attached only when it is', () => {
    const sentAt = '2026-12-10T10:26:44Z';
    expect(earlierQuoteLine({ quoteNr: '1001', prisform: 'fast', sentAt, attached: true }))
      .toBe('Vi skickade tidigare offert #1001 den 10 december från vår förra adress. Den finns bifogad igen här.');
    expect(earlierQuoteLine({ quoteNr: '1001', prisform: 'ungefar', sentAt, attached: false }))
      .toBe('Vi skickade tidigare prisuppskattning #1001 den 10 december från vår förra adress.');
  });
  it('offers an earlier quote again only while it is still current', () => {
    for (const decision of ['pending', 'accepted', 'proceeded']) expect(earlierQuoteStillCurrent({ decision, superseded_at: null })).toBe(true);
    for (const decision of ['withdrawn', 'declined']) expect(earlierQuoteStillCurrent({ decision, superseded_at: null })).toBe(false);
    expect(earlierQuoteStillCurrent({ decision: 'pending', superseded_at: '2026-12-10T10:00:00Z' })).toBe(false);
  });
  it('puts the address note, then the quote line, then the reply', () => {
    expect(newMailReplyText('Hej!', 'Vi skickade tidigare offert #7.')).toBe(`${NEW_ADDRESS_NOTE}\n\nVi skickade tidigare offert #7.\n\nHej!`);
    expect(newMailReplyText('Hej!', null)).toBe(withNewAddressNote('Hej!'));
  });
  it('counts a mailbox change only when both addresses are known and differ', () => {
    expect(normalizeMailbox('  Info@Firma.SE ')).toBe('info@firma.se');
    expect(mailboxChanged('gammal@firma.se', 'NY@firma.se')).toBe(true);
    expect(mailboxChanged('ny@firma.se', ' NY@firma.se')).toBe(false);
    expect(mailboxChanged(null, 'ny@firma.se')).toBe(false);
    expect(mailboxChanged('gammal@firma.se', null)).toBe(false);
  });
  it('puts the note in the draft once, so the person approving can edit or remove it', () => {
    const draft = draftWithNewAddress('Hej Anna!', 'Vi skickade tidigare offert #1001 den 10 december från vår förra adress.');
    expect(draft).toBe(`${NEW_ADDRESS_NOTE}\n\nVi skickade tidigare offert #1001 den 10 december från vår förra adress.\n\nHej Anna!`);
    expect(draftWithNewAddress(draft, 'en gång till')).toBe(draft);
  });
  it('attaches the earlier quote again only while the approved text still names it', () => {
    expect(mentionsQuote('Vi skickade tidigare offert #1001 den 10 december.', '1001')).toBe(true);
    expect(mentionsQuote('Hej Anna! Vi kommer på tisdag.', '1001')).toBe(false);
    expect(mentionsQuote('Offert #10011 gäller.', '1001')).toBe(false);
  });
  it('quotes the customer and our latest reply, each bounded', () => {
    expect(quotedContext('Kan ni komma?', 'Ja, på tisdag.')).toBe('Kan ni komma?\n\nVårt senaste svar:\nJa, på tisdag.');
    expect(quotedContext('Kan ni komma?', null)).toBe('Kan ni komma?');
    expect(quotedContext(null, null)).toBeNull();
    const long = quotedContext('a'.repeat(5000), 'b'.repeat(5000)) ?? '';
    expect(long.length).toBeLessThan(1500);
    expect(long).toContain('Vårt senaste svar:');
  });
});
