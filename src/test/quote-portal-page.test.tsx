// Customer-facing copy on the public quote portal (/offert/$token).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QuotePortalPage } from '@/components/estim/quote-portal-page';
import type { SentQuoteSnapshot } from '@/lib/quote-delivery-flag';
import { sanitizePortalLookup } from '@/lib/quote-portal';
import { getPortalQuote } from '@/lib/quote-portal.functions';

const portalMock = vi.fn();
const otherMock = vi.fn();

vi.mock('@tanstack/react-start', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-start')>('@tanstack/react-start');
  return {
    ...actual,
    useServerFn: (fn: unknown) => (fn === getPortalQuote ? portalMock : otherMock),
  };
});

const TOKEN = 'a'.repeat(64);

const BASE_SNAP: SentQuoteSnapshot = {
  version: 1,
  quote_nr: '1004',
  quote_version: 2,
  prisform: 'ungefar',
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
    email: 'anna@example.se',
    phone: '070-555 44 33',
    address: 'Sjövägen 4',
    place: 'Nacka',
  },
  lines: [{ t: 'Elinstallation', typ: 'arbete', q: 10, u: 'h', p: 650, rot: true }],
  totals: { exkl: 6500, moms: 1625, inkl: 8125, arb: 6500, mat: 0, av: 2437, betala: 5688 },
};

async function renderPortal(opts: {
  status: string;
  decision: string;
  prisform?: 'fast' | 'ungefar';
  decidedName?: string | null;
  thanksInPlace?: boolean;
}) {
  const prisform = opts.prisform ?? 'ungefar';
  const parsed = sanitizePortalLookup({
    status: opts.status,
    id: 'sq2',
    quote_nr: '1004',
    quote_version: 2,
    prisform,
    snapshot: { ...BASE_SNAP, prisform },
    expires_at: BASE_SNAP.expires_at,
    decision: opts.decision,
    decided_name: opts.decidedName ?? null,
    decided_at: opts.decision === 'pending' ? null : '2026-12-09T10:00:00Z',
    history: [],
  });
  if (parsed.status !== 'ok') throw new Error('lookup not accepted');
  if (opts.thanksInPlace) parsed.view.thanks_in_place = true;
  portalMock.mockResolvedValue({ enabled: true, status: 'ok', view: parsed.view });
  render(<QuotePortalPage token={TOKEN} />);
  await screen.findByRole('heading', {
    name: prisform === 'fast' ? 'Offert #1004' : 'Prisuppskattning #1004',
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('QuotePortalPage customer copy', () => {
  it('uses channel-neutral reply copy in the footer and never mentions WhatsApp-meddelandet', async () => {
    await renderPortal({ status: 'open', decision: 'pending', prisform: 'fast' });

    const footer = document.querySelector('footer');
    expect(footer).toBeTruthy();
    expect(footer!.textContent).toContain('Har du frågor? Svara direkt på meddelandet från Estim El AB.');
    expect(document.body.textContent).not.toContain('WhatsApp-meddelandet');
  });

  it('uses channel-neutral reply copy on an expired quote', async () => {
    await renderPortal({ status: 'expired', decision: 'pending', prisform: 'fast' });

    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('Svara direkt på meddelandet om du vill ha en uppdaterad offert.');
    expect(banner.textContent).not.toContain('Svara direkt på mejlet');
  });

  it('uses neutral message prompt copy without asking the customer to propose a platsbesök', async () => {
    await renderPortal({ status: 'open', decision: 'pending', prisform: 'ungefar' });

    const heading = screen.getByRole('heading', { name: 'Vill du gå vidare med prisuppskattningen?' });
    const actionPanel = heading.closest('section');
    expect(actionPanel).toBeTruthy();
    expect(actionPanel!.textContent).toContain(
      'Inte bindande — företaget får besked att prisnivån känns bra och återkommer om nästa steg.',
    );
    expect(actionPanel!.textContent).not.toContain('platsbesök');
    expect(actionPanel!.textContent).not.toContain('förslag på tid');

    const textarea = screen.getByLabelText('Meddelande (valfritt)') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe('Något du vill att vi ska veta');
    expect(textarea.placeholder).not.toContain('platsbesök');
  });

  it('says återkommer om nästa steg in the proceeded thank-you banner without mentioning platsbesök', async () => {
    await renderPortal({
      status: 'proceeded',
      decision: 'proceeded',
      prisform: 'ungefar',
      decidedName: 'Anna Lind',
    });

    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain(
      'Tack Anna Lind! Estim El AB har fått besked att du vill gå vidare med prisuppskattningen och återkommer om nästa steg.',
    );
    expect(banner.textContent).not.toContain('platsbesök');
  });
});

describe('the thanks after a decision (PORTAL_THANKS, plan item 14)', () => {
  it('today: the thanks is the banner at the top, with the whole name', async () => {
    await renderPortal({ status: 'proceeded', decision: 'proceeded', decidedName: 'Anna Svensson' });
    expect(screen.getByRole('status').textContent).toContain('Tack Anna Svensson!');
    expect(screen.getByRole('status').tagName).toBe('DIV');
  });

  it.each(['accepted', 'proceeded', 'declined'] as const)('with the flag a %s quote thanks by first name where the buttons were', async decision => {
    await renderPortal({ status: decision, decision, decidedName: 'Anna Svensson', thanksInPlace: true, prisform: decision === 'accepted' ? 'fast' : 'ungefar' });
    const thanks = screen.getAllByRole('status');
    expect(thanks).toHaveLength(1);
    expect(thanks[0]!.tagName).toBe('SECTION');
    expect(thanks[0]!.textContent).toContain('Tack Anna!');
    expect(document.body.textContent).not.toContain('Tack Anna Svensson!');
    // Below the terms, where the action panel sits for an open quote.
    const terms = Array.from(document.querySelectorAll('section')).find(x => x.textContent?.includes('Villkor:'));
    expect(terms && (terms.compareDocumentPosition(thanks[0]!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
  });

  it('a one-word name is used whole, and no name gives no greeting', async () => {
    await renderPortal({ status: 'proceeded', decision: 'proceeded', decidedName: 'Anna', thanksInPlace: true });
    expect(screen.getByRole('status').textContent).toContain('Tack Anna!');
    cleanup();
    await renderPortal({ status: 'declined', decision: 'declined', decidedName: null, thanksInPlace: true });
    expect(screen.getByRole('status').textContent).not.toContain('Tack');
  });
});
