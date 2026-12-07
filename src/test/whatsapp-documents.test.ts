import { describe, expect, it, vi } from 'vitest';
import { DOCUMENT_URL_SECONDS, documentFilename, documentsEnabled, selectDocuments, requestedDocuments, documentPromiseWithoutAttachment, type LibraryDocument } from '../../supabase/functions/_shared/document-policy';
import { deliverWhatsApp } from '../../supabase/functions/_shared/whatsapp';
import { deliverDocumentReply } from '../../supabase/functions/_shared/document-delivery';
import type { SupabaseClient } from '@supabase/supabase-js';

// A chainable stand-in for the Supabase query builder: every filter returns itself, and awaiting it gives the result.
type Result = { data: unknown; error: unknown };
type Builder = { select: () => Builder; eq: (key: string, value: unknown) => Builder; order: () => Builder; update: (value: Record<string, unknown>) => Builder;
  single: () => Promise<Result>; maybeSingle: () => Promise<Result>; then: (resolve: (value: Result) => unknown) => Promise<unknown> };
type SentBody = { to: string; text: string; document_url?: string; document_filename?: string };

const insurance: LibraryDocument = { id: 'insurance', name: 'Försäkringsbevis', doc_type: 'forsakring', description: 'när kunden frågar om försäkring', file_path: 'company/insurance.pdf', file_name: 'original.PDF' };
const certificate = { ...insurance, id: 'certificate', name: 'Certifikat', file_path: 'company/certificate.png', file_name: 'original.png' };
const SENDER = '111222333';
const input = { phoneNumberId: SENDER, to: '+46 700 000 000', text: 'Här är vårt försäkringsbevis.', target: 'https://example.test/webhook/estim-wa-send', secret: 'test', lastCustomerWaAt: new Date().toISOString() };

type Manual = { id: string; kind: 'library' | 'upload'; file_path: string; file_name: string; mime: string };
function fixture(docs: LibraryDocument[], enabled = true, manual: Manual[] = [], manualError: unknown = null) {
  const states: Record<string, string> = Object.fromEntries([...docs, ...manual].map(d => [d.id, 'reserved']));
  const signed = vi.fn(async (_path: string, _seconds: number) => ({ data: { signedUrl: 'https://storage.example.test/signed' }, error: null }));
  const buckets: string[] = [];
  const db = { storage: { from: (bucket: string) => { buckets.push(bucket); return { createSignedUrl: signed }; } }, from: (table: string) => {
    const filters: Record<string, unknown> = {}; let patch: Record<string, unknown> | undefined;
    const result = () => {
      if (table === 'channels') return { data: { company_id: 'company', phone_number_id: SENDER }, error: null };
      if (table === 'messages') return { data: { company_id: 'company', thread_id: 'thread', document_ids: docs.map(d => d.id) }, error: null };
      if (table === 'companies') return { data: { settings: [false, false, false, enabled] }, error: null };
      if (table === 'drafts') return { data: { document_ids: docs.map(d => d.id) }, error: null };
      if (table === 'company_documents') return { data: filters['id'] ? docs.find(d => d.id === filters['id']) : manual.find(m => m.kind === 'library' && m.file_path === filters['file_path']) ? { id: 'doc' } : null, error: null };
      if (table === 'message_attachments') {
        if (patch) {
          const id = String(filters['id']);
          // A conditional claim (state = reserved) finds no row once another delivery took it.
          if (filters['state'] && states[id] !== filters['state']) return { data: null, error: null };
          states[id] = String(patch['state']); return { data: { id }, error: null };
        }
        return manualError ? { data: null, error: manualError } : { data: manual.map(m => ({ ...m, state: states[m.id] })), error: null };
      }
      if (patch) { const id = String(filters['id']); if (filters['state'] && states[id] !== filters['state']) return { data: null, error: true }; states[id] = String(patch['state']); return { data: { id }, error: null }; }
      return { data: docs.map(d => ({ ...d, document_id: d.id, state: states[d.id] })), error: null };
    };
    const builder: Builder = { select: () => builder, eq: (key: string, value: unknown) => { filters[key] = value; return builder; }, order: () => builder, update: (value: Record<string, unknown>) => { patch = value; return builder; }, single: async () => result(), maybeSingle: async () => result(), then: (resolve: (value: Result) => unknown) => Promise.resolve(result()).then(resolve) };
    return builder;
  } };
  return { db: db as unknown as SupabaseClient, signed, states, buckets };
}

describe('WhatsApp document rules', () => {
  it('uses the library opt-in and fails closed when absent', () => {
    expect(documentsEnabled([true, true, false, true])).toBe(true);
    expect(documentsEnabled([true, true, false, false])).toBe(false);
    expect(documentsEnabled(null)).toBe(false);
  });
  it('selects only library IDs and does not duplicate already sent documents', () => {
    expect(selectDocuments(['insurance', 'missing', 'insurance'], [insurance], [], true)).toEqual([insurance]);
    expect(selectDocuments(['insurance'], [insurance], ['insurance'], true)).toEqual([]);
  });
  it('never selects documents while off or without matching instructions', () => {
    expect(selectDocuments(['insurance'], [insurance], [], false)).toEqual([]);
    expect(selectDocuments(['insurance'], [{ ...insurance, description: '' }], [], true)).toEqual([]);
  });
  it('permits the explicit lost-insurance-proof request but not a repeated factual question', () => {
    const requested = requestedDocuments('kan du skicka försäkringsbevis, jag har mistat den', [insurance], ['insurance']);
    expect(requested).toEqual(['insurance']);
    expect(selectDocuments(['insurance'], [insurance], ['insurance'], true, requested)).toEqual([insurance]);
    expect(requestedDocuments('har ni försäkring?', [insurance], ['insurance'])).toEqual([]);
  });
  it('resolves send på nytt to the latest document group without bypassing opt-out', () => {
    const requested = requestedDocuments('send på nytt', [insurance, certificate], ['insurance']);
    expect(requested).toEqual(['insurance']);
    expect(selectDocuments(['insurance'], [insurance], ['insurance'], false, requested)).toEqual([]);
  });
  it.each(['Här kommer det igen', 'Jag bifogar beviset.', 'Se bifogat.', 'Här är vårt försäkringsbevis.'])('blocks the unaccompanied document promise %s', async text => {
    expect(documentPromiseWithoutAttachment(text, 0)).toBe(true);
    const f = fixture([]), request = vi.fn(); vi.stubGlobal('fetch', request);
    try { expect((await deliverDocumentReply(f.db, 'm', { ...input, text })).sent).toBe(false); expect(request).not.toHaveBeenCalled(); } finally { vi.unstubAllGlobals(); }
  });
  it('delivers a repeated factual insurance answer without any attachment', async () => {
    const f = fixture([]), request = vi.fn(async (_url: unknown, _options?: RequestInit) => Response.json({ ok: true, phone_number_id: SENDER, message_id: 'id' })); vi.stubGlobal('fetch', request);
    try { expect((await deliverDocumentReply(f.db, 'm', { ...input, text: 'Ja, vi har försäkring.' })).sent).toBe(true); expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body)).document_url).toBeUndefined(); } finally { vi.unstubAllGlobals(); }
  });
  it('signs links for exactly 24 hours and preserves the correct extension', async () => {
    expect(DOCUMENT_URL_SECONDS).toBe(86400);
    expect(documentFilename(insurance)).toBe('Försäkringsbevis.pdf');
    expect(documentFilename(certificate)).toBe('Certifikat.png');
    const f = fixture([insurance]); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, phone_number_id: SENDER, message_id: 'id' })));
    try { await deliverDocumentReply(f.db, 'm', input); expect(f.signed).toHaveBeenCalledWith(insurance.file_path, 86400); } finally { vi.unstubAllGlobals(); }
  });
  it('sends one document with the answer as caption', async () => {
    const f = fixture([insurance]); const request = vi.fn(async (_url: unknown, _options?: RequestInit) => Response.json({ ok: true, phone_number_id: SENDER, message_id: 'id' })); vi.stubGlobal('fetch', request);
    try { expect((await deliverDocumentReply(f.db, 'm', input)).sent).toBe(true); expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ phone_number_id: SENDER, to: '46700000000', text: input.text, document_url: 'https://storage.example.test/signed', document_filename: 'Försäkringsbevis.pdf' }); expect(f.states['insurance']).toBe('sent'); } finally { vi.unstubAllGlobals(); }
  });
  it('sends text first then every document with its name', async () => {
    const f = fixture([insurance, certificate]); const bodies: SentBody[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, options: RequestInit) => { bodies.push(JSON.parse(String(options.body))); return Response.json({ ok: true, phone_number_id: SENDER, message_id: `id-${bodies.length}` }); }));
    try { expect((await deliverDocumentReply(f.db, 'm', input)).sent).toBe(true); expect(bodies.map(b => b.text)).toEqual([input.text, 'Försäkringsbevis', 'Certifikat']); expect(bodies[0]).toEqual({ phone_number_id: SENDER, to: '46700000000', text: input.text }); expect(bodies[2]?.document_filename).toBe('Certifikat.png'); } finally { vi.unstubAllGlobals(); }
  });
  it('blocks stale document answers when the setting is off', async () => {
    const f = fixture([insurance], false), request = vi.fn(); vi.stubGlobal('fetch', request);
    try { expect((await deliverDocumentReply(f.db, 'm', input)).sent).toBe(false); expect(request).not.toHaveBeenCalled(); } finally { vi.unstubAllGlobals(); }
  });
  it('keeps no-document payload as sender, to and text only', async () => {
    const bodies: unknown[] = [];
    await deliverWhatsApp(input, async (_url, options) => { bodies.push(JSON.parse(String(options?.body))); return Response.json({ ok: true, phone_number_id: SENDER, message_id: 'id' }); });
    expect(bodies).toEqual([{ phone_number_id: SENDER, to: '46700000000', text: input.text }]);
  });
  it('does not retry uncertain document deliveries', async () => {
    const f = fixture([insurance]), request = vi.fn(async () => { throw new Error('timeout'); }); vi.stubGlobal('fetch', request);
    try { expect((await deliverDocumentReply(f.db, 'm', input)).sent).toBe(false); expect(f.states['insurance']).toBe('unknown'); expect((await deliverDocumentReply(f.db, 'm', input)).sent).toBe(false); expect(request).toHaveBeenCalledTimes(1); } finally { vi.unstubAllGlobals(); }
  });

  it('sends a file a person uploaded as a document, from its own bucket', async () => {
    const upload: Manual = { id: 'up1', kind: 'upload', file_path: 'company/thread/r1/offert.pdf', file_name: 'Offert till Anna', mime: 'application/pdf' };
    const f = fixture([], true, [upload]); const request = vi.fn(async (_url: unknown, _options?: RequestInit) => Response.json({ ok: true, phone_number_id: SENDER, message_id: 'id' })); vi.stubGlobal('fetch', request);
    try {
      expect((await deliverDocumentReply(f.db, 'm', { ...input, text: 'Här kommer offerten.' })).sent).toBe(true);
      expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ phone_number_id: SENDER, to: '46700000000', text: 'Här kommer offerten.', document_url: 'https://storage.example.test/signed', document_filename: 'Offert till Anna.pdf' });
      expect(f.buckets).toContain('draft-attachments'); expect(f.states['up1']).toBe('sent');
    } finally { vi.unstubAllGlobals(); }
  });
  it('a library document a person attached goes out even with AI document sending off', async () => {
    const lib: Manual = { id: 'lib1', kind: 'library', file_path: 'company/insurance.pdf', file_name: 'Försäkringsbevis', mime: 'application/pdf' };
    const f = fixture([], false, [lib]); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, phone_number_id: SENDER, message_id: 'id' })));
    try { expect((await deliverDocumentReply(f.db, 'm', input)).sent).toBe(true); expect(f.buckets).toContain('company-documents'); expect(f.states['lib1']).toBe('sent'); } finally { vi.unstubAllGlobals(); }
  });
  it('an attachment another delivery took after it was read is not sent again', async () => {
    const upload: Manual = { id: 'up1', kind: 'upload', file_path: 'company/thread/r1/offert.pdf', file_name: 'Offert', mime: 'application/pdf' };
    const f = fixture([], true, [upload]); const request = vi.fn(); vi.stubGlobal('fetch', request);
    // The other delivery claims it between this one's read and its claim.
    f.signed.mockImplementation(async () => { f.states['up1'] = 'attempted'; return { data: { signedUrl: 'https://storage.example.test/signed' }, error: null }; });
    try {
      expect((await deliverDocumentReply(f.db, 'm', { ...input, text: 'Här.' })).sent).toBe(false);
      expect(request).not.toHaveBeenCalled(); expect(f.states['up1']).toBe('attempted');
    } finally { vi.unstubAllGlobals(); }
  });
  it('a failed attachment lookup blocks the send instead of dropping what was chosen', async () => {
    const f = fixture([], true, [], { code: '500' }), request = vi.fn(); vi.stubGlobal('fetch', request);
    try { expect((await deliverDocumentReply(f.db, 'm', { ...input, text: 'Hej!' })).sent).toBe(false); expect(request).not.toHaveBeenCalled(); } finally { vi.unstubAllGlobals(); }
  });
  it('before the attachments SQL exists, replies go out as before', async () => {
    const f = fixture([], true, [], { code: 'PGRST205' }); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, phone_number_id: SENDER, message_id: 'id' })));
    try { expect((await deliverDocumentReply(f.db, 'm', { ...input, text: 'Hej!' })).sent).toBe(true); } finally { vi.unstubAllGlobals(); }
  });
});
