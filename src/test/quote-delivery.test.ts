import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  hasAttachedQuote,
  isQuoteDeliveryFlagOn,
  quotePdfFileName,
  type SentQuoteSnapshot,
} from '@/lib/quote-delivery-flag';
import { generateQuotePdf } from '@/lib/quote-pdf-server';
import { prepareSentQuoteDelivery } from '@/lib/quote-delivery.server';
import { renderQuoteCardEmailHtml } from '../../supabase/functions/_shared/quote-email-card';
import { deliverDocumentReply } from '../../supabase/functions/_shared/document-delivery';

const SAMPLE_SNAPSHOT: SentQuoteSnapshot = {
  version: 1,
  quote_nr: '1004',
  quote_version: 2,
  prisform: 'fast',
  owners: 1,
  add_on: false,
  issued_at: '2026-12-08T12:00:00.000Z',
  expires_at: '2027-01-07T12:00:00.000Z',
  job: 'Installera 4 nya vägguttag i köket',
  company: {
    name: 'Estim El AB',
    email: 'offert@estimel.se',
    org_nr: '556123-4567',
    phone: '070-123 45 67',
    address: 'Storgatan 1, Stockholm',
    terms_text: 'F-skatt finns. Betalning 30 dagar.',
  },
  customer: {
    name: 'Anna Lind',
    email: 'anna@example.se',
    phone: '070-999 88 77',
    address: 'Sjövägen 4',
    place: 'Nacka',
  },
  lines: [
    { t: 'Montering vägguttag', typ: 'arbete', q: 4, u: 'h', p: 650, rot: true },
    { t: 'Vägguttag standard inkl. kabel', typ: 'material', q: 4, u: 'st', p: 150, rot: false },
    { t: 'Framkörning', typ: 'ovrigt', q: 1, u: 'st', p: 450, rot: false },
    { t: 'Tillval: dimmer', typ: 'arbete', q: 1, u: 'h', p: 650, rot: true, opt: true },
  ],
  totals: { exkl: 3650, moms: 912.5, inkl: 4563, arb: 2600, mat: 1050, av: 975, betala: 3588 },
};

describe('quote delivery helpers, PDF and card email (M2)', () => {
  it('keeps QUOTE_DELIVERY off by default and formats safe filenames', () => {
    expect(isQuoteDeliveryFlagOn(undefined)).toBe(false);
    expect(isQuoteDeliveryFlagOn('')).toBe(false);
    expect(isQuoteDeliveryFlagOn('false')).toBe(false);
    expect(isQuoteDeliveryFlagOn('true')).toBe(true);
    expect(isQuoteDeliveryFlagOn('1')).toBe(true);
    expect(hasAttachedQuote(['Offert #1004'])).toBe(true);
    expect(hasAttachedQuote(['bild.jpg'])).toBe(false);
    expect(quotePdfFileName('1004', 'fast')).toBe('Offert-1004.pdf');
    expect(quotePdfFileName('1004', 'ungefar')).toBe('Prisuppskattning-1004.pdf');
  });

  it('generates a valid multi-page-capable PDF with SHA-256 for fast and estimate quotes', async () => {
    const fastPdf = await generateQuotePdf(SAMPLE_SNAPSHOT);
    expect(fastPdf.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(new TextDecoder().decode(fastPdf.bytes.slice(0, 5))).toBe('%PDF-');
    const loadedFast = await PDFDocument.load(fastPdf.bytes);
    expect(loadedFast.getPageCount()).toBe(1);

    const manyLines = Array.from({ length: 28 }, (_, i) => ({
      t: `Arbetsmoment ${i + 1} i kök och hall`,
      typ: 'arbete' as const,
      q: 1,
      u: 'h',
      p: 650,
      rot: false,
    }));
    const estPdf = await generateQuotePdf({
      ...SAMPLE_SNAPSHOT,
      prisform: 'ungefar',
      lines: manyLines,
      totals: { ...SAMPLE_SNAPSHOT.totals, av: 0, betala: 4563 },
    });
    const loadedEst = await PDFDocument.load(estPdf.bytes);
    expect(loadedEst.getPageCount()).toBeGreaterThan(1);
  });

  it('renders the full card email with all lines, correct badge, ROT label and HTML escaping', () => {
    const html = renderQuoteCardEmailHtml({
      replyText: 'Hej Anna!\n\nHär kommer offerten <script>alert(1)</script>.',
      snapshot: SAMPLE_SNAPSHOT,
    });
    expect(html).toContain('Estim El AB');
    expect(html).toContain('Slutgiltig offert · Fast pris');
    expect(html).toContain('Montering vägguttag');
    expect(html).toContain('Tillval: dimmer');
    expect(html).toContain('Att betala efter ROT');
    expect(html).toContain('556123-4567');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('wordmark.png');

    const estHtml = renderQuoteCardEmailHtml({
      replyText: 'Hej! Här är en prisuppskattning.',
      snapshot: {
        ...SAMPLE_SNAPSHOT,
        prisform: 'ungefar',
        totals: { ...SAMPLE_SNAPSHOT.totals, av: 0, betala: 3564 },
      },
      quotedParentText: 'Hej! Kan ni installera 4 uttag?',
    });
    expect(estHtml).toContain('Prisuppskattning · Ej slutgiltig');
    expect(estHtml).toContain('Totalt inkl. moms (ca)');
    expect(estHtml).not.toContain('Att betala efter ROT');
    expect(estHtml).toContain('--- Ursprungligt meddelande ---');
  });

  it('uploads PDF, records sent_quotes with hashed token, and fails closed on storage or RPC errors', async () => {
    const uploaded: { path: string; size: number }[] = [];
    const removed: string[][] = [];
    const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
    const makeAdmin = (opts?: { uploadErr?: boolean; rpcErr?: boolean }) => ({
      from: (table: string) => ({
        select: () => {
          const chain = {
            eq: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
              if (table === 'threads') return { data: { id: 't1', job: 'Eluttag kök', place: 'Nacka', customer_id: 'cu1' }, error: null };
              if (table === 'quotes') return { data: { id: 'q1', nr: '1004', version: 1, owners: 1, add_on: false, prisform: 'ungefar', lines: SAMPLE_SNAPSHOT.lines }, error: null };
              if (table === 'companies') return { data: { id: 'c1', name: 'Estim El AB', reply_to_email: 'offert@estimel.se' }, error: null };
              if (table === 'company_quote_settings') return { data: { org_nr: '556123-4567', phone: '070-123 45 67', address: null, validity_days: 45, terms_text: 'F-skatt' }, error: null };
              if (table === 'email_connections') return { data: null, error: null };
              if (table === 'customers') return { data: { name: 'Anna Lind', email: 'anna@example.se', phone: null, address: null, place: 'Nacka' }, error: null };
              if (table === 'company_branding') return { data: null, error: null };
              return { data: null, error: null };
            },
          };
          return chain;
        },
      }),
      storage: {
        from: () => ({
          upload: async (path: string, bytes: Uint8Array) => {
            if (opts?.uploadErr) return { data: null, error: { message: 'boom' } };
            uploaded.push({ path, size: bytes.byteLength });
            return { data: { path }, error: null };
          },
          remove: async (paths: string[]) => {
            removed.push(paths);
            return { data: [], error: null };
          },
          download: async () => ({ data: null, error: { message: 'missing' } }),
        }),
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (opts?.rpcErr) return { data: null, error: { message: 'rpc_err' } };
        return { data: { id: 'sq1' }, error: null };
      },
    });

    const skipped = await prepareSentQuoteDelivery(makeAdmin() as never, {
      companyId: 'c1', threadId: 't1', messageId: 'm1', attachments: [], channel: 'email',
    });
    expect(skipped).toEqual({ ok: true, skipped: true });

    const ok = await prepareSentQuoteDelivery(makeAdmin() as never, {
      companyId: 'c1', threadId: 't1', messageId: 'm1', attachments: ['Offert #1004'], channel: 'email',
    });
    expect(ok).toMatchObject({ ok: true, sentQuoteId: 'sq1' });
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.path).toMatch(/^c1\/t1\/[0-9a-f-]+\.pdf$/);
    expect(rpcCalls[0]!.fn).toBe('estim_record_sent_quote');
    expect(String(rpcCalls[0]!.args['p_token_hash'])).toMatch(/^[0-9a-f]{64}$/);
    expect(String(rpcCalls[0]!.args['p_pdf_sha256'])).toMatch(/^[0-9a-f]{64}$/);

    const failUp = await prepareSentQuoteDelivery(makeAdmin({ uploadErr: true }) as never, {
      companyId: 'c1', threadId: 't1', messageId: 'm1', attachments: ['Offert #1004'], channel: 'email',
    });
    expect(failUp.ok).toBe(false);

    const failRpc = await prepareSentQuoteDelivery(makeAdmin({ rpcErr: true }) as never, {
      companyId: 'c1', threadId: 't1', messageId: 'm1', attachments: ['Offert #1004'], channel: 'wa',
    });
    expect(failRpc.ok).toBe(false);
    expect(removed).toHaveLength(1);
  });

  it('delivers quote PDF on WhatsApp only when quoteDelivery is enabled, and never on default/auto-reply calls', async () => {
    const sentPayloads: Record<string, unknown>[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
      sentPayloads.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ ok: true, message_id: 'wamid.1', phone_number_id: '123456789' }), { status: 200 });
    });
    try {
      const makeDb = (sentQuote: Record<string, unknown> | null) => ({
        from: (table: string) => {
          const chain = {
            select: () => chain,
            eq: () => chain,
            order: () => chain,
            single: async () => {
              if (table === 'messages') return { data: { company_id: 'c1', thread_id: 't1', document_ids: [] }, error: null };
              if (table === 'companies') return { data: { settings: [true, true, false, true] }, error: null };
              return { data: null, error: null };
            },
            maybeSingle: async () => {
              if (table === 'channels') return { data: { company_id: 'c1', phone_number_id: '123456789' }, error: null };
              if (table === 'sent_quotes') return { data: sentQuote, error: null };
              return { data: null, error: null };
            },
            then: (fn: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve(fn({ data: [], error: null })),
          };
          return chain;
        },
        storage: {
          from: () => ({
            createSignedUrl: async () => ({ data: { signedUrl: 'https://storage.test/quote.pdf' }, error: null }),
          }),
        },
      });

      const sq = { id: 'sq1', quote_nr: '1004', quote_version: 1, prisform: 'ungefar', pdf_path: 'c1/t1/q.pdf', snapshot: SAMPLE_SNAPSHOT };
      const baseInput = {
        channel: 'wa', text: 'Hej! Här har du detaljerna för jobbet.', lastCustomerWaAt: new Date().toISOString(),
        target: 'https://n8n.test/wa', secret: 's'.repeat(32), to: '+46701234567',
      };

      // Default (auto-reply / flag off): never attaches quote PDF.
      const resOff = await deliverDocumentReply(makeDb(sq) as never, 'm1', baseInput);
      expect(resOff.sent).toBe(true);
      expect(sentPayloads.at(-1)?.['document_filename']).toBeUndefined();

      // Enabled (manual human send with QUOTE_DELIVERY=true): attaches Prisuppskattning-1004.pdf.
      const resOn = await deliverDocumentReply(makeDb(sq) as never, 'm1', baseInput, { quoteDelivery: true });
      expect(resOn.sent).toBe(true);
      expect(sentPayloads.at(-1)).toMatchObject({
        document_url: 'https://storage.test/quote.pdf',
        document_filename: 'Prisuppskattning-1004.pdf',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('guarantees email-send and write-reply keep quote delivery off for auto-replies and when flag is off', () => {
    const root = resolve(__dirname, '../..');
    const emailSend = readFileSync(resolve(root, 'supabase/functions/email-send/index.ts'), 'utf8');
    const autoBranch = emailSend.slice(emailSend.indexOf('if (isAutoReply)'), emailSend.indexOf('} else {'));
    expect(autoBranch).not.toContain('loadSentQuoteForMessage');
    expect(emailSend).toContain('isQuoteDeliveryEnabled(Deno.env?.get?.("QUOTE_DELIVERY"))');

    const writeReply = readFileSync(resolve(root, 'supabase/functions/write-reply/index.ts'), 'utf8');
    expect(writeReply).toContain('isQuoteDeliveryEnabled(Deno.env?.get?.("QUOTE_DELIVERY"))');
  });
});
