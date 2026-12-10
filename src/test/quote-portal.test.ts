import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  computePortalTotals,
  isQuotePortalFlagOn,
  quotePortalUrl,
  sanitizePortalLookup,
} from '@/lib/quote-portal';
import {
  downloadPortalQuotePdf,
  hashPortalToken,
  lookupPortalQuote,
  submitPortalDecision,
} from '@/lib/quote-portal.server';
import { generateQuotePdf } from '@/lib/quote-pdf-server';
import type { SentQuoteSnapshot } from '@/lib/quote-delivery-flag';
import { renderQuoteCardEmailHtml } from '../../supabase/functions/_shared/quote-email-card';
import { verifyPortalUrlMatchesHash } from '../../supabase/functions/_shared/sent-quote-delivery';

const TOKEN = 'a'.repeat(64);
const TOKEN_HASH = hashPortalToken(TOKEN);

const SNAP: SentQuoteSnapshot = {
  version: 1,
  quote_nr: '1004',
  quote_version: 2,
  prisform: 'fast',
  owners: 1,
  add_on: false,
  issued_at: '2026-12-08T12:00:00.000Z',
  expires_at: '2027-01-07T12:00:00.000Z',
  job: 'Elcentral och 4 vägguttag i kök',
  company: {
    name: 'Estim El AB',
    email: 'offert@estimel.se',
    org_nr: '556123-4567',
    phone: '070-123 45 67',
    address: 'Storgatan 1, Stockholm',
    terms_text: 'F-skatt finns.',
  },
  customer: {
    name: 'Anna Lind',
    email: 'anna.secret@example.se',
    phone: '070-555 44 33',
    address: 'Sjövägen 4',
    place: 'Nacka',
  },
  lines: [
    { t: 'Elinstallation', typ: 'arbete', q: 250, u: 'h', p: 650, rot: true },
    { t: 'Material', typ: 'material', q: 1, u: 'st', p: 5000, rot: false },
    { t: 'Tillval: dimmer', typ: 'arbete', q: 2, u: 'h', p: 650, rot: true, opt: true },
  ],
  totals: { exkl: 167500, moms: 41875, inkl: 209375, arb: 162500, mat: 5000, av: 50000, betala: 159375 },
};

describe('public quote portal /offert/$token (M3)', () => {
  it('keeps QUOTE_PORTAL off by default and cryptographically binds portal URLs to token_hash', async () => {
    expect(isQuotePortalFlagOn(undefined)).toBe(false);
    expect(isQuotePortalFlagOn('false')).toBe(false);
    expect(isQuotePortalFlagOn('true')).toBe(true);
    expect(quotePortalUrl('https://app.estim.se/', TOKEN)).toBe(`https://app.estim.se/offert/${TOKEN}`);
    expect(quotePortalUrl('http://app.estim.se', TOKEN)).toBeNull();
    expect(quotePortalUrl('https://app.estim.se', 'short')).toBeNull();

    const okUrl = await verifyPortalUrlMatchesHash(`https://app.estim.se/offert/${TOKEN}`, TOKEN_HASH);
    expect(okUrl).toBe(`https://app.estim.se/offert/${TOKEN}`);
    expect(await verifyPortalUrlMatchesHash(`https://app.estim.se/offert/${'b'.repeat(64)}`, TOKEN_HASH)).toBeNull();
    expect(await verifyPortalUrlMatchesHash(`http://app.estim.se/offert/${TOKEN}`, TOKEN_HASH)).toBeNull();
  });

  it('strips customer email/phone and preserves prior sent version history in sanitized portal view', () => {
    const res = sanitizePortalLookup({
      status: 'open',
      id: 'sq2',
      quote_nr: '1004',
      quote_version: 2,
      prisform: 'fast',
      snapshot: SNAP,
      expires_at: SNAP.expires_at,
      decision: 'pending',
      accepted_pdf_path: null,
      token_hash: TOKEN_HASH,
      history: [
        {
          id: 'sq1',
          quote_nr: '1004',
          quote_version: 1,
          prisform: 'ungefar',
          created_at: '2026-12-01T10:00:00.000Z',
          decision: 'pending',
          decided_at: null,
          snapshot: SNAP,
        },
      ],
    });
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    const serialized = JSON.stringify(res.view);
    expect(serialized).not.toContain('anna.secret@example.se');
    expect(serialized).not.toContain('070-555 44 33');
    expect(serialized).not.toContain(TOKEN_HASH);
    expect(res.view.customer).toEqual({ name: 'Anna Lind', address: 'Sjövägen 4', place: 'Nacka' });
    expect(res.view.history).toHaveLength(1);
    expect(res.view.history[0]!.quote_version).toBe(1);
  });

  it('recalculates ROT cap live for 1 vs 2 owners and optional add-ons', () => {
    const oneOwner = computePortalTotals(SNAP.lines, 'fast', { addOn: false, owners: 1 });
    const twoOwners = computePortalTotals(SNAP.lines, 'fast', { addOn: false, owners: 2 });
    const withAddOn = computePortalTotals(SNAP.lines, 'fast', { addOn: true, owners: 2 });
    expect(oneOwner.av).toBe(50000);
    expect(twoOwners.av).toBeGreaterThan(50000);
    expect(twoOwners.betala).toBeLessThan(oneOwner.betala);
    expect(withAddOn.inkl).toBeGreaterThan(twoOwners.inkl);
  });

  it.each(['success', 'rpc-error', 'rejection'] as const)('returns an open quote when a then-only mark-opened RPC ends in %s', async outcome => {
    const lookup = {
      status: 'open', id: 'sq-1', quote_nr: SNAP.quote_nr, quote_version: SNAP.quote_version,
      prisform: SNAP.prisform, snapshot: SNAP, expires_at: SNAP.expires_at, decision: 'pending', history: [],
    };
    type RpcResult = { data: unknown; error: { code: string } | null };
    const consumed = vi.fn();
    const rpc = vi.fn((fn: string, _args: Record<string, unknown>) => ({
      // PostgREST builders are thenables, not Promises: there is deliberately no catch method.
      then: (fulfilled: (result: RpcResult) => unknown, rejected: (error: unknown) => unknown) => {
        consumed(fn);
        const result: Promise<RpcResult> = fn === 'estim_quote_portal_lookup'
          ? Promise.resolve({ data: lookup, error: null })
          : outcome === 'rejection' ? Promise.reject(new Error('mark-opened failed'))
          : Promise.resolve({ data: outcome === 'success', error: outcome === 'rpc-error' ? { code: 'XX000' } : null });
        return result.then(fulfilled, rejected);
      },
    }));
    const expected = sanitizePortalLookup(lookup);
    expect(expected.status).toBe('ok');
    await expect(lookupPortalQuote({ rpc } as never, TOKEN, { markOpened: true })).resolves.toEqual(expected);
    expect(rpc).toHaveBeenCalledWith('estim_quote_portal_mark_opened', { p_token_hash: TOKEN_HASH });
    expect(consumed.mock.calls.map(([fn]) => fn)).toEqual(['estim_quote_portal_lookup', 'estim_quote_portal_mark_opened']);
  });

  it('renders digital receipt PDF for accepted quotes and CTA button in quote card email', async () => {
    const receipt = await generateQuotePdf(SNAP, { approval: { name: 'Anna Lind', decidedAt: '2026-12-08T15:00:00Z' } });
    expect(new TextDecoder().decode(receipt.bytes.slice(0, 5))).toBe('%PDF-');
    expect((await PDFDocument.load(receipt.bytes)).getPageCount()).toBe(1);

    const url = `https://app.estim.se/offert/${TOKEN}`;
    const fastHtml = renderQuoteCardEmailHtml({ replyText: 'Hej!', snapshot: SNAP, portalUrl: url });
    expect(fastHtml).toContain('Visa och godkänn offert');
    expect(fastHtml).toContain(url);

    const estHtml = renderQuoteCardEmailHtml({
      replyText: 'Hej!',
      snapshot: { ...SNAP, prisform: 'ungefar' },
      portalUrl: url,
    });
    expect(estHtml).toContain('Öppna och godkänn prisuppskattning');
    expect(estHtml).toContain('godkänner för nästa steg eller avböjer');
  });

  it('handles accepted decision with receipt PDF, company mailbox confirmation, and Resend notice', async () => {
    const uploaded: string[] = [];
    const updatedPaths: string[] = [];
    const confCalls: unknown[] = [];
    const notices: { to: string; subject: string; html: string }[] = [];
    let currentStatus = 'open';
    let currentDecision = 'pending';
    let acceptedPath: string | null = null;

    const admin = {
      from: (table: string) => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          limit: async () => (table === 'company_members' ? { data: [{ user_id: 'u1' }], error: null } : { data: [], error: null }),
          maybeSingle: async () => {
            if (table === 'companies') return { data: { name: 'Estim El AB' }, error: null };
            if (table === 'company_branding') return { data: null, error: null };
            return { data: null, error: null };
          },
          update: (vals: Record<string, unknown>) => ({
            eq: () => ({
              eq: async () => {
                if (typeof vals['accepted_pdf_path'] === 'string') {
                  acceptedPath = vals['accepted_pdf_path'];
                  updatedPaths.push(acceptedPath);
                }
                return { error: null };
              },
            }),
          }),
        };
        return chain;
      },
      auth: {
        admin: {
          getUserById: async () => ({ data: { user: { email: 'owner@estimel.se' } }, error: null }),
        },
      },
      storage: {
        from: () => ({
          upload: async (path: string) => {
            uploaded.push(path);
            return { data: { path }, error: null };
          },
          download: async () => ({
            data: { arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]).buffer },
            error: null,
          }),
        }),
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'estim_quote_portal_lookup') {
          if (args['p_token_hash'] !== TOKEN_HASH) return { data: { status: 'invalid' }, error: null };
          return {
            data: {
              status: currentStatus,
              id: 'sq-1',
              company_id: 'c1',
              thread_id: 't1',
              quote_nr: '1004',
              quote_version: 2,
              prisform: 'fast',
              snapshot: SNAP,
              pdf_path: 'c1/t1/orig.pdf',
              accepted_pdf_path: acceptedPath,
              expires_at: SNAP.expires_at,
              decision: currentDecision,
              decided_name: currentDecision === 'accepted' ? 'Anna Lind' : null,
              decided_at: currentDecision === 'accepted' ? '2026-12-08T15:00:00Z' : null,
              history: [],
            },
            error: null,
          };
        }
        if (fn === 'estim_quote_portal_mark_opened') return { data: true, error: null };
        if (fn === 'estim_quote_portal_decide') {
          currentStatus = 'accepted';
          currentDecision = 'accepted';
          return {
            data: { ok: true, id: 'sq-1', company_id: 'c1', thread_id: 't1', decision: 'accepted', quote_nr: '1004', quote_version: 2, prisform: 'fast' },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };

    const looked = await lookupPortalQuote(admin as never, TOKEN, { markOpened: true });
    expect(looked.status).toBe('ok');

    const res = await submitPortalDecision(
      admin as never,
      { token: TOKEN, decision: 'accepted', name: 'Anna Lind', choice: { addOn: true, owners: 2 }, ip: '198.51.100.1' },
      {
        SUPABASE_URL: 'https://proj.supabase.co',
        INTERNAL_FUNCTION_KEY: 'k'.repeat(40),
        RESEND_NOTIFY_ENABLED: 'true',
        RESEND_API_KEY: 're_test',
        RESEND_FROM: 'estim <notiser@estim.se>',
        APP_URL: 'https://app.estim.se',
      },
      {
        fetcher: vi.fn(async (_u, init) => {
          confCalls.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response(JSON.stringify({ ok: true, provider_message_id: 'msg-conf-1' }), { status: 200 });
        }) as unknown as typeof fetch,
        sendNotice: async (mail) => {
          notices.push({ to: mail.to, subject: mail.subject, html: mail.html });
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(uploaded).toEqual(['c1/t1/accepted-sq-1.pdf']);
    expect(updatedPaths).toEqual(['c1/t1/accepted-sq-1.pdf']);
    expect(confCalls).toEqual([{ quote_confirmation_id: 'sq-1' }]);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.to).toBe('owner@estimel.se');
    expect(notices[0]!.html).toContain('/inkorg?konversation=t1');

    const pdf = await downloadPortalQuotePdf(admin as never, TOKEN);
    expect(pdf.ok).toBe(true);
    if (pdf.ok) expect(pdf.filename).toBe('Offert-1004-godkand.pdf');

    expect((await downloadPortalQuotePdf(admin as never, 'bad')).ok).toBe(false);
  });
});
