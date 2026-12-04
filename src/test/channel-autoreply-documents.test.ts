import { describe, expect, it, vi } from 'vitest';
import { attachmentBase64, prepareAutoReplyDocuments, type AutoReplyDocumentPort } from '@/lib/channel-autoreply-documents';
import { DOC_MAX_BYTES } from '@/lib/documents';

const doc = { id: 'doc', name: 'Arbetsbeskrivning', description: '', doc_type: 'ovrigt', file_path: 'company/doc.pdf', file_name: 'original.pdf' };
const input = { companyId: 'company', text: 'Här är dokumentet.', selected: ['doc'],
  reservations: [{ documentId: 'doc', filePath: doc.file_path, state: 'reserved' }] };
function setup(): AutoReplyDocumentPort {
  return { original: vi.fn(async () => doc), open: vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))) };
}
describe('company library email attachments', () => {
  it('allows any library document type, including other documents without a description', async () => {
    const port = setup();
    const files = await prepareAutoReplyDocuments(input, port);
    expect(files).toHaveLength(1);
    expect(files[0]?.filename).toBe('Arbetsbeskrivning.pdf');
    expect(files[0]?.bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(port.original).toHaveBeenCalledWith('company', 'doc');
  });
  it('rejects a foreign-company original before opening it', async () => {
    const port = setup(); port.original = vi.fn(async () => ({ ...doc, file_path: 'other/doc.pdf' }));
    await expect(prepareAutoReplyDocuments({ ...input, reservations: [{ documentId: 'doc', filePath: 'other/doc.pdf', state: 'reserved' }] }, port)).rejects.toThrow('unavailable-document');
    expect(port.open).not.toHaveBeenCalled();
  });
  it('rejects a changed original before opening it', async () => {
    const port = setup(); port.original = vi.fn(async () => ({ ...doc, file_path: 'company/replaced.pdf' }));
    await expect(prepareAutoReplyDocuments(input, port)).rejects.toThrow('unavailable-document');
    expect(port.open).not.toHaveBeenCalled();
  });
  it('rejects encoded traversal even with a matching reservation', async () => {
    const port = setup(); const path = 'company/%2e%2e/other.pdf';
    port.original = vi.fn(async () => ({ ...doc, file_path: path }));
    await expect(prepareAutoReplyDocuments({ ...input, reservations: [{ documentId: 'doc', filePath: path, state: 'reserved' }] }, port)).rejects.toThrow('unavailable-document');
    expect(port.open).not.toHaveBeenCalled();
  });
  it('does not retry an attempted or uncertain document reservation', async () => {
    const port = setup();
    await expect(prepareAutoReplyDocuments({ ...input, reservations: [{ documentId: 'doc', filePath: doc.file_path, state: 'unknown' }] }, port)).rejects.toThrow('invalid-selection');
    expect(port.open).not.toHaveBeenCalled();
  });
  it.each(['Här är dokumentet.', 'Här är försäkringsbeviset.', 'Här är certifikatet.'])('does not allow a promised attachment without a selected document (%s)', async text => {
    await expect(prepareAutoReplyDocuments({ ...input, text, selected: [], reservations: [] }, setup())).rejects.toThrow('missing-attachment');
  });
  it('still allows a factual answer that only mentions a document', async () => {
    expect(await prepareAutoReplyDocuments({ ...input, text: 'Ja, dokumentet gäller hela 2027.', selected: [], reservations: [] }, setup())).toEqual([]);
  });
  it('bounds streamed bytes, not just the declared size', async () => {
    const port = setup(); port.open = vi.fn(async () => new Response(new Uint8Array(DOC_MAX_BYTES + 1), { headers: { 'content-length': '1' } }));
    await expect(prepareAutoReplyDocuments(input, port)).rejects.toThrow('attachment-too-large');
  });
  it('encodes binary originals without changing their bytes', () => expect(attachmentBase64(new Uint8Array([0, 255, 1]))).toBe('AP8B'));
});