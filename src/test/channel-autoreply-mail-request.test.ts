import { describe, expect, it } from 'vitest';
import { buildLibraryEmailRequest, type LibraryEmailReply } from '../../supabase/functions/_shared/library-email-request';

// jsdom's Blob has no arrayBuffer(); FileReader reads the part's bytes in every test environment.
const bytesOf = (file: Blob) => new Promise<ArrayBuffer>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as ArrayBuffer);
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(file);
});

const input: LibraryEmailReply = { to: { email: 'customer@example.test', name: 'Kund' }, subject: 'Re: Förfrågan',
  html: '<p>Här är dokumentet.</p>', replyToMessageId: 'incoming-provider-id',
  attachments: [{ filename: 'Arbetsbeskrivning.pdf', contentType: 'application/pdf', bytes: new Uint8Array([0, 255, 1]) }] };
describe('prepared library email provider requests', () => {
  it('keeps Unipile replies in the original provider conversation with a multipart attachment', async () => {
    const request = buildLibraryEmailRequest('unipile', input);
    expect(request.body).toBeInstanceOf(FormData);
    if (!(request.body instanceof FormData)) throw new Error('Expected multipart');
    expect(request.body.get('reply_to_provider_id')).toBe('incoming-provider-id');
    expect(request.body.get('to[0][email]')).toBe('customer@example.test');
    expect(request.headers.has('Content-Type')).toBe(false);
    const file = request.body.get('attachments[0]');
    if (!(file instanceof Blob)) throw new Error('Expected file');
    expect(new Uint8Array(await bytesOf(file))).toEqual(new Uint8Array([0, 255, 1]));
  });
  it('keeps Nylas replies in the original conversation with the message form part', () => {
    const request = buildLibraryEmailRequest('nylas', input);
    if (!(request.body instanceof FormData)) throw new Error('Expected multipart');
    const metadata = request.body.get('message');
    if (typeof metadata !== 'string') throw new Error('Expected metadata');
    expect(JSON.parse(metadata)['reply_to_message_id']).toBe('incoming-provider-id');
    expect(request.body.get('Arbetsbeskrivning.pdf')).toBeInstanceOf(Blob);
    expect(request.headers.has('Content-Type')).toBe(false);
  });
  it('rejects recipient separators instead of adding recipients', () => {
    expect(() => buildLibraryEmailRequest('unipile', { ...input, to: { email: 'one@example.test,two@example.test' } })).toThrow('invalid-recipient');
  });
});