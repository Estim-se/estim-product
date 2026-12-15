import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Thread } from '@/data/inbox';
import { calc, kr } from '@/lib/quote';
import { quoteRows } from '@/lib/quotes-overview';
import { generateQuotePdf } from '@/lib/quote-pdf-server';
import { prepareSentQuoteDelivery } from '@/lib/quote-delivery.server';
import type { SentQuoteSnapshot } from '@/lib/quote-delivery-flag';
import { sanitizePortalLookup } from '@/lib/quote-portal';
import { extractTenderPdfPageText } from '@/lib/tender-pdf-text.server';
import { replyHtmlToText, trimEmailReply } from '@/lib/mail-quote';
import {
  renderQuoteCardEmailHtml,
  renderQuoteCardEmailText,
  type QuoteEmailCardSnapshot,
} from '../../supabase/functions/_shared/quote-email-card';
import { loadSentQuoteForMessage } from '../../supabase/functions/_shared/sent-quote-delivery';

const fx = vi.hoisted(() => ({
  openDrawer: vi.fn(),
  select: vi.fn(),
  simNew: vi.fn(),
  navigate: vi.fn(),
  loadPortal: vi.fn(),
  threads: [] as Thread[],
  workspace: { mode: 'real', data: { quotePortal: false, messages: [], audit: [], company: { name: 'Estim El AB', reply_to_email: 'offert@estimel.se' } } } as { mode: string; data: unknown },
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate }));
vi.mock('@tanstack/react-start', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-start')>('@tanstack/react-start');
  return {
    ...actual,
    useServerFn: () => fx.loadPortal,
  };
});
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => ({
    state: { threads: fx.threads },
    actions: { openDrawer: fx.openDrawer, select: fx.select, simNew: fx.simNew },
  }),
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => fx.workspace }));
vi.mock('@/lib/email-client', () => ({ getEmailConnection: async () => null }));

import { OfferterV2 } from '@/components/estim/v2/offerter-v2';
import { QuoteTable } from '@/components/estim/quote-table';
import { QuotePdf } from '@/components/estim/quote-pdf';
import { QuotePortalPage } from '@/components/estim/quote-portal-page';

const line = (p: number) => ({ t: 'Arbete', typ: 'arbete', q: 1, u: 'st', p, rot: true });

function makeThread(
  id: string,
  nr: string,
  status: string,
  sent: boolean,
  price: number,
  extra: Partial<Thread> = {},
): Thread {
  return {
    id,
    name: 'Anna Lind',
    ini: 'AL',
    ch: 'email',
    chs: ['email'],
    time: '10:00',
    place: 'Nacka',
    addr: 'Sjövägen 4',
    phone: '070-111 22 33',
    email: 'anna@example.se',
    job: `Jobb ${nr}`,
    status,
    read: true,
    autopilot: false,
    waWin: false,
    msgs: sent ? [{ from: 'vv', ch: 'email', time: '10:00', text: 'Offert', quote: true }] : [],
    asks: [],
    facts: [],
    why: '',
    att: [],
    events: [['10:00', 'Skapad']],
    q: { nr, owners: 1, addOn: false, prisform: 'fast', lines: [line(price)] },
    ...extra,
  };
}

const SAMPLE_SNAPSHOT: SentQuoteSnapshot = {
  version: 1,
  quote_nr: '1003',
  quote_version: 1,
  prisform: 'fast',
  owners: 1,
  add_on: false,
  issued_at: '2026-12-15T10:00:00.000Z',
  expires_at: '2027-01-14T10:00:00.000Z',
  job: 'Extra uttag i tvättstuga',
  company: {
    name: 'Estim El AB',
    email: 'offert@estimel.se',
    org_nr: '556123-4567',
    phone: '070-123 45 67',
    address: 'Storgatan 1, Stockholm',
    terms_text: 'Betalning 30 dagar.',
  },
  customer: {
    name: 'Anna Lind',
    email: 'anna@example.se',
    phone: '070-999 88 77',
    address: 'Sjövägen 4',
    place: 'Nacka',
  },
  lines: [{ t: 'Montering extra uttag', typ: 'arbete', q: 2, u: 'h', p: 650, rot: true }],
  totals: { exkl: 1300, moms: 325, inkl: 1625, arb: 1300, mat: 0, av: 488, betala: 1137 },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.body.style.overflow = '';
  fx.threads = [];
});

describe('Offerter add-on quote labels (CASES)', () => {
  it('indents add-on rows under their main quote in OfferterV2, shows "Tillägg till #1002" and main total with add-ons', () => {
    const main = makeThread('t-main', '1002', 'vunnen', true, 10000, {
      case: { kind: 'huvud', parentId: null, relatedId: null, completedAt: null },
    });
    const other = makeThread('t-other', '1001', 'vunnen', true, 4000, {
      case: { kind: 'huvud', parentId: null, relatedId: null, completedAt: null },
    });
    const addOn = makeThread('t-addon', '1003', 'vunnen', true, 2000, {
      case: { kind: 'tillagg', parentId: 't-main', relatedId: null, completedAt: null },
    });
    const draftAddOn = makeThread('t-addon-draft', '1004', 'svar', false, 1000, {
      case: { kind: 'tillagg', parentId: 't-main', relatedId: null, completedAt: null },
    });
    const declinedAddOn = makeThread('t-addon-declined', '1005', 'oppnad', true, 5000, {
      case: { kind: 'tillagg', parentId: 't-main', relatedId: null, completedAt: null },
      sentQuote: { nr: '1005', version: 1, decision: 'declined', openedAt: null, decidedAt: null, reason: null },
    });

    fx.threads = [main, other, addOn, draftAddOn, declinedAddOn];
    const view = render(<OfferterV2 />);

    // Utkast tab: add-on whose parent is in Vunna stands alone (depth 0) with "Tillägg till #1002".
    const draftCards = view.getAllByTestId('quote-card');
    expect(draftCards).toHaveLength(1);
    expect(draftCards[0]).not.toHaveClass('v2-quote-addon');
    expect(within(draftCards[0]!).getByText('Tillägg till #1002')).toBeTruthy();

    // Vunna tab: addOn is placed immediately after main and indented; other follows after.
    fireEvent.click(view.getByRole('tab', { name: /Vunna/ }));
    const wonCards = view.getAllByTestId('quote-card');
    expect(wonCards.map((r) => within(r).getByRole('heading').textContent)).toEqual([
      'Jobb 1002',
      'Jobb 1003',
      'Jobb 1001',
    ]);
    expect(wonCards[0]).not.toHaveClass('v2-quote-addon');
    expect(wonCards[1]).toHaveClass('v2-quote-addon');
    expect(wonCards[1]).toHaveAttribute('data-depth', '1');
    expect(within(wonCards[1]!).getByText('Tillägg till #1002')).toBeTruthy();

    // Main quote displays its own total + total with non-declined add-ons (1002 + 1003 + 1004, excluding declined 1005).
    const ownBetala = calc(main.q!).betala;
    const withAddOns = ownBetala + calc(addOn.q!).betala + calc(draftAddOn.q!).betala;
    expect(wonCards[0]!.textContent).toContain(kr(ownBetala));
    expect(wonCards[0]!.textContent).toContain(`Totalt med tillägg: ${kr(withAddOns)}`);
    expect(wonCards[2]!.textContent).not.toContain('Totalt med tillägg');
  });

  it('keeps OfferterV2 unchanged when CASES is off (no t.case)', () => {
    const a = makeThread('t1', '1001', 'svar', false, 1000);
    const b = makeThread('t2', '1002', 'svar', false, 2000);
    fx.threads = [a, b];
    expect(quoteRows([a, b] as never, [a, b])).toEqual([
      { thread: a, depth: 0, addOnLabel: null, totals: null },
      { thread: b, depth: 0, addOnLabel: null, totals: null },
    ]);
    const view = render(<OfferterV2 />);
    const cards = view.getAllByTestId('quote-card');
    expect(cards).toHaveLength(2);
    for (const c of cards) {
      expect(c).not.toHaveClass('v2-quote-addon');
      expect(c.textContent).not.toContain('Tillägg till');
      expect(c.textContent).not.toContain('Totalt med tillägg');
    }
  });

  it('indents add-on rows, shows "Tillägg till #1002" and totals in v1 QuoteTable, and stays unchanged with CASES off', () => {
    const main = makeThread('t-main', '1002', 'vunnen', true, 8000, {
      case: { kind: 'huvud', parentId: null, relatedId: null, completedAt: null },
    });
    const other = makeThread('t-other', '1001', 'skickad', true, 3000, {
      case: { kind: 'huvud', parentId: null, relatedId: null, completedAt: null },
    });
    const addOn = makeThread('t-addon', '1003', 'svar', false, 2000, {
      case: { kind: 'tillagg', parentId: 't-main', relatedId: null, completedAt: null },
    });
    fx.threads = [main, other, addOn];

    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <QuoteTable />
      </QueryClientProvider>,
    );
    const bodyRows = view.container.querySelectorAll('tbody tr');
    expect(bodyRows).toHaveLength(3);
    // Order: main (#1002), add-on (#1003), other (#1001)
    expect(bodyRows[0]!.textContent).toContain('#1002');
    expect(bodyRows[0]!.textContent).toContain(`Totalt med tillägg: ${kr(calc(main.q!).betala + calc(addOn.q!).betala)}`);
    expect(bodyRows[1]).toHaveClass('quote-addon-row');
    expect(bodyRows[1]).toHaveAttribute('data-depth', '1');
    expect(bodyRows[1]!.textContent).toContain('#1003');
    expect(bodyRows[1]!.textContent).toContain('Tillägg till #1002');
    expect(bodyRows[2]!.textContent).toContain('#1001');
    expect(bodyRows[2]).not.toHaveClass('quote-addon-row');

    // Clicking the add-on quote number opens QuotePdf with "Tillägg till offert #1002".
    fireEvent.click(within(bodyRows[1] as HTMLElement).getByRole('link', { name: '#1003' }));
    expect(screen.getByRole('dialog', { name: 'Offert #1003' }).textContent).toContain('Tillägg till offert #1002');
    cleanup();

    // Flag off: no case on threads => unchanged
    fx.threads = [makeThread('t1', '1001', 'svar', false, 1000), makeThread('t2', '1002', 'svar', false, 2000)];
    const offView = render(<QuoteTable />);
    expect(offView.container.querySelector('.quote-addon-row')).toBeNull();
    expect(offView.container.textContent).not.toContain('Tillägg till');
    expect(offView.container.textContent).not.toContain('Totalt med tillägg');
  });
});

describe('Browser QuotePdf and server PDF add-on label', () => {
  it('renders "Tillägg till offert #1002" in browser QuotePdf for an add-on and omits it otherwise', () => {
    const parent = makeThread('t-main', '1002', 'vunnen', true, 10000, {
      case: { kind: 'huvud', parentId: null, relatedId: null, completedAt: null },
    });
    const addOn = makeThread('t-addon', '1003', 'svar', false, 2000, {
      case: { kind: 'tillagg', parentId: 't-main', relatedId: null, completedAt: null },
    });
    const plain = makeThread('t-plain', '1004', 'svar', false, 2000);

    const qc = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <QuotePdf thread={addOn} threads={[parent, addOn]} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText('Offertdokument').textContent).toContain('Tillägg till offert #1002');

    rerender(
      <QueryClientProvider client={qc}>
        <QuotePdf thread={plain} threads={[parent, plain]} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText('Offertdokument').textContent).not.toContain('Tillägg till offert');
  });

  it('renders "Tillägg till offert #1002" in server-generated PDF when parent_quote_nr is set and omits it when absent', async () => {
    const withParent = await generateQuotePdf({ ...SAMPLE_SNAPSHOT, parent_quote_nr: '1002' });
    const withPages = await extractTenderPdfPageText(withParent.bytes);
    expect(withPages[0]).toContain('Offert #1003');
    expect(withPages[0]).toContain('Tillägg till offert #1002');

    const receipt = await generateQuotePdf(
      { ...SAMPLE_SNAPSHOT, parent_quote_nr: '1002' },
      { approval: { name: 'Anna Lind', decidedAt: '2026-12-15T12:00:00Z' } },
    );
    const receiptPages = await extractTenderPdfPageText(receipt.bytes);
    expect(receiptPages[0]).toContain('Tillägg till offert #1002');

    const withoutParent = await generateQuotePdf(SAMPLE_SNAPSHOT);
    const withoutPages = await extractTenderPdfPageText(withoutParent.bytes);
    expect(withoutPages[0]).toContain('Offert #1003');
    expect(withoutPages[0]).not.toContain('Tillägg till offert');
  });

  it('shows "Tillägg till offert #1002" on the quote portal when snapshot carries parent_quote_nr', async () => {
    const token = 'a'.repeat(64);
    const parsed = sanitizePortalLookup({
      status: 'open',
      id: 'sq-1',
      quote_nr: '1003',
      quote_version: 1,
      prisform: 'fast',
      snapshot: { ...SAMPLE_SNAPSHOT, parent_quote_nr: '1002' },
      expires_at: SAMPLE_SNAPSHOT.expires_at,
      decision: 'pending',
      history: [],
    });
    expect(parsed.status).toBe('ok');
    if (parsed.status !== 'ok') return;
    expect(parsed.view.parent_quote_nr).toBe('1002');

    fx.loadPortal.mockResolvedValue({ enabled: true, status: 'ok', view: parsed.view });
    render(<QuotePortalPage token={token} />);
    expect(await screen.findByText('Tillägg till offert #1002')).toBeTruthy();
    cleanup();

    const parsedWithout = sanitizePortalLookup({
      status: 'open',
      id: 'sq-2',
      quote_nr: '1003',
      quote_version: 1,
      prisform: 'fast',
      snapshot: SAMPLE_SNAPSHOT,
      expires_at: SAMPLE_SNAPSHOT.expires_at,
      decision: 'pending',
      history: [],
    });
    expect(parsedWithout.status).toBe('ok');
    if (parsedWithout.status !== 'ok') return;
    expect(parsedWithout.view.parent_quote_nr).toBeUndefined();
    fx.loadPortal.mockResolvedValue({ enabled: true, status: 'ok', view: parsedWithout.view });
    render(<QuotePortalPage token={token} />);
    expect(await screen.findByRole('heading', { name: 'Offert #1003' })).toBeTruthy();
    expect(screen.queryByText(/Tillägg till offert/)).toBeNull();
  });
});

describe('Quote email card add-on label', () => {
  const BASE_CARD: QuoteEmailCardSnapshot = {
    quote_nr: '1003',
    quote_version: 1,
    prisform: 'fast',
    owners: 1,
    add_on: false,
    issued_at: SAMPLE_SNAPSHOT.issued_at,
    expires_at: SAMPLE_SNAPSHOT.expires_at,
    job: SAMPLE_SNAPSHOT.job,
    company: SAMPLE_SNAPSHOT.company,
    customer: { name: SAMPLE_SNAPSHOT.customer.name },
    lines: SAMPLE_SNAPSHOT.lines,
    totals: SAMPLE_SNAPSHOT.totals,
  };

  it('renders "Tillägg till offert #1002" in HTML and plain text when parent_quote_nr is set, escapes HTML, and omits when absent', () => {
    const html = renderQuoteCardEmailHtml({
      replyText: 'Hej Anna! Här kommer tilläggsofferten.',
      snapshot: { ...BASE_CARD, parent_quote_nr: '1002' },
    });
    expect(html).toContain('Tillägg till offert #1002');

    const text = renderQuoteCardEmailText({
      replyText: 'Hej Anna! Här kommer tilläggsofferten.',
      snapshot: { ...BASE_CARD, parent_quote_nr: '1002' },
    });
    expect(text).toContain('Tillägg till offert #1002');

    // Escapes special characters in HTML output
    const xssHtml = renderQuoteCardEmailHtml({
      replyText: 'Hej!',
      snapshot: { ...BASE_CARD, parent_quote_nr: '1002<script>alert(1)</script>' },
    });
    expect(xssHtml).not.toContain('<script>');
    expect(xssHtml).toContain('Tillägg till offert #1002&lt;script&gt;alert(1)&lt;/script&gt;');

    // Omitted when absent, null, or blank
    for (const parent_quote_nr of [undefined, null, '   '] as const) {
      const snap = parent_quote_nr === undefined ? BASE_CARD : { ...BASE_CARD, parent_quote_nr };
      expect(renderQuoteCardEmailHtml({ replyText: 'Hej!', snapshot: snap })).not.toContain('Tillägg till offert');
      expect(renderQuoteCardEmailText({ replyText: 'Hej!', snapshot: snap })).not.toContain('Tillägg till offert');
    }

    // Reply-trimming comparison still matches a quoted add-on card cleanly
    const quoted = replyHtmlToText(html);
    expect(quoted).toContain('Tillägg till offert #1002');
    const trimmed = trimEmailReply({
      body: `Toppen, kör på det!\n\nDen tis 15 dec. 2026 kl 10:00 skrev Estim El AB <offert@estimel.se>:\n\n${quoted}`,
      threadMatched: true,
      comparisonTexts: [quoted],
      mailbox: 'offert@estimel.se',
    });
    expect(trimmed.text).toBe('Toppen, kör på det!');
    expect(trimmed.rule).toBe('text-structure');
  });

  it('passes parent_quote_nr through loadSentQuoteForMessage and handles older snapshots without it', async () => {
    const makeDb = (snapshot: Record<string, unknown>) => ({
      from: () => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({
            data: {
              id: 'sq1',
              quote_nr: '1003',
              quote_version: 1,
              prisform: 'fast',
              pdf_path: 'c1/t1/q.pdf',
              token_hash: 'a'.repeat(64),
              snapshot,
            },
            error: null,
          }),
        };
        return chain;
      },
    });

    const withParent = await loadSentQuoteForMessage(makeDb({ ...BASE_CARD, parent_quote_nr: '1002' }) as never, 'c1', 'm1');
    expect(withParent.ok).toBe(true);
    if (withParent.ok) expect(withParent.quote?.snapshot.parent_quote_nr).toBe('1002');

    const older = await loadSentQuoteForMessage(makeDb({ ...BASE_CARD }) as never, 'c1', 'm1');
    expect(older.ok).toBe(true);
    if (older.ok) expect(older.quote?.snapshot.parent_quote_nr).toBeUndefined();
  });
});

describe('prepareSentQuoteDelivery with CASES parent_quote_nr', () => {
  function makeDeliveryAdmin() {
    const tablesQueried: string[] = [];
    const uploadedPdfs: Uint8Array[] = [];
    const recordedSnapshots: SentQuoteSnapshot[] = [];

    const admin = {
      from: (table: string) => {
        tablesQueried.push(table);
        const filters: Record<string, unknown> = {};
        const chain = {
          select: () => chain,
          eq: (col: string, val: unknown) => {
            filters[col] = val;
            return chain;
          },
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => {
            if (table === 'threads') return { data: { id: 't-addon', job: 'Extra uttag', place: 'Nacka', customer_id: 'cu1' }, error: null };
            if (table === 'quotes') {
              if (filters['thread_id'] === 't-main') return { data: { nr: '1002' }, error: null };
              return { data: { id: 'q-addon', nr: '1003', version: 1, owners: 1, add_on: false, prisform: 'fast', lines: SAMPLE_SNAPSHOT.lines }, error: null };
            }
            if (table === 'companies') return { data: { id: 'c1', name: 'Estim El AB', reply_to_email: 'offert@estimel.se' }, error: null };
            if (table === 'company_quote_settings') return { data: { org_nr: '556123-4567', phone: '070-123 45 67', address: null, validity_days: 30, terms_text: null }, error: null };
            if (table === 'email_connections') return { data: null, error: null };
            if (table === 'customers') return { data: { name: 'Anna Lind', email: 'anna@example.se', phone: null, address: null, place: 'Nacka' }, error: null };
            if (table === 'company_branding') return { data: null, error: null };
            if (table === 'thread_cases') return { data: { kind: 'tillagg', parent_thread_id: 't-main' }, error: null };
            return { data: null, error: null };
          },
        };
        return chain;
      },
      storage: {
        from: () => ({
          upload: async (_path: string, bytes: Uint8Array) => {
            uploadedPdfs.push(bytes);
            return { data: { path: _path }, error: null };
          },
          remove: async () => ({ data: [], error: null }),
          download: async () => ({ data: null, error: { message: 'missing' } }),
        }),
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'estim_record_sent_quote') recordedSnapshots.push(args['p_snapshot'] as SentQuoteSnapshot);
        return { data: { id: 'sq-1' }, error: null };
      },
    };

    return { admin, tablesQueried, uploadedPdfs, recordedSnapshots };
  }

  it('includes parent_quote_nr in snapshot and PDF when CASES covers the channel', async () => {
    const { admin, tablesQueried, uploadedPdfs, recordedSnapshots } = makeDeliveryAdmin();
    const res = await prepareSentQuoteDelivery(
      admin as never,
      { companyId: 'c1', threadId: 't-addon', messageId: 'm1', attachments: ['Offert #1003'], channel: 'email' },
      { CASES: 'email' },
    );
    expect(res.ok).toBe(true);
    expect(tablesQueried).toContain('thread_cases');
    expect(recordedSnapshots[0]?.parent_quote_nr).toBe('1002');
    const pages = await extractTenderPdfPageText(uploadedPdfs[0]!);
    expect(pages[0]).toContain('Tillägg till offert #1002');
  });

  it('omits parent_quote_nr and never reads thread_cases when CASES is off or does not cover the channel', async () => {
    const off = makeDeliveryAdmin();
    const resOff = await prepareSentQuoteDelivery(
      off.admin as never,
      { companyId: 'c1', threadId: 't-addon', messageId: 'm1', attachments: ['Offert #1003'], channel: 'email' },
      {},
    );
    expect(resOff.ok).toBe(true);
    expect(off.tablesQueried).not.toContain('thread_cases');
    expect(off.recordedSnapshots[0]?.parent_quote_nr).toBeUndefined();
    const offPages = await extractTenderPdfPageText(off.uploadedPdfs[0]!);
    expect(offPages[0]).not.toContain('Tillägg till offert');

    const waUncovered = makeDeliveryAdmin();
    const resWa = await prepareSentQuoteDelivery(
      waUncovered.admin as never,
      { companyId: 'c1', threadId: 't-addon', messageId: 'm1', attachments: ['Offert #1003'], channel: 'wa' },
      { CASES: 'email' },
    );
    expect(resWa.ok).toBe(true);
    expect(waUncovered.tablesQueried).not.toContain('thread_cases');
    expect(waUncovered.recordedSnapshots[0]?.parent_quote_nr).toBeUndefined();
  });
});
