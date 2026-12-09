import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import type { Thread } from '@/data/inbox';
import { calc, kr } from '@/lib/quote';
import { declinedLabel, filterQuotes, quoteMetaFromData, quoteSummary, quoteTab, tabCounts } from '@/lib/quotes-overview';
import { latestSentQuotes, type SentQuote } from '@/lib/sent-quote';

const fx = vi.hoisted(() => ({ openDrawer: vi.fn(), select: vi.fn(), simNew: vi.fn(), navigate: vi.fn(), threads: [] as unknown[], workspace: { mode: 'demo', data: null } as { mode: string; data: unknown } }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: fx.threads }, actions: { openDrawer: fx.openDrawer, select: fx.select, simNew: fx.simNew } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => fx.workspace }));

import { OfferterV2 } from '@/components/estim/v2/offerter-v2';

const line = (p: number) => ({ t: 'Arbete', typ: 'arbete', q: 1, u: 'st', p, rot: true });
function thread(id: string, status: string, sent: boolean, price: number): Thread {
  return {
    id, name: `Kund ${id}`, ini: 'K', ch: 'email', chs: ['email'], time: '10:00', place: 'Borås', addr: '', phone: '', email: '',
    job: `Jobb ${id}`, status, read: true, autopilot: false, waWin: false,
    msgs: sent ? [{ from: 'vv', ch: 'email', time: '10:00', text: 'Offert', quote: true }] : [],
    asks: [], facts: [], why: '', att: [], events: [],
    q: { nr: `10${id}`, owners: 1, addOn: false, prisform: 'fast', lines: [line(price)] },
  };
}
const threads = [thread('1', 'svar', false, 1000), thread('2', 'skickad', true, 2000), thread('3', 'oppnad', true, 3000), thread('4', 'vunnen', true, 4000), { ...thread('5', 'svar', false, 1), q: null }];

const sq = (decision: string, extra: Partial<SentQuote> = {}): SentQuote => ({ nr: '100', version: 1, decision, openedAt: null, decidedAt: null, reason: null, ...extra });
// 6 declined with a reason, 7 proceeded, 8 accepted but not marked won, 9 a new version sent after a decline (pending).
const decided: Thread[] = [
  ...threads,
  { ...thread('6', 'oppnad', true, 6000), sentQuote: sq('declined', { decidedAt: '2026-12-03T10:20:00Z', reason: 'Vi valde en annan firma' }) },
  { ...thread('7', 'oppnad', true, 7000), sentQuote: sq('proceeded', { decidedAt: '2026-12-04T10:20:00Z' }) },
  { ...thread('8', 'oppnad', true, 8000), sentQuote: sq('accepted', { decidedAt: '2026-12-04T10:20:00Z' }) },
  { ...thread('9', 'skickad', true, 9000), sentQuote: sq('pending', { version: 2 }) },
];
const realWorkspace = (quotePortal: boolean) => ({ mode: 'real', data: { quotePortal, messages: [], audit: [] } });

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.workspace = { mode: 'demo', data: null }; });

describe('declined quotes (QUOTE_PORTAL)', () => {
  it('puts declined quotes under Avslutade and keeps Går vidare, accepted and a re-sent version under Skickade', () => {
    expect(filterQuotes(decided, 'avslutade').map(t => t.id)).toEqual(['6']);
    expect(filterQuotes(decided, 'skickade').map(t => t.id)).toEqual(['2', '3', '7', '8', '9']);
    expect(tabCounts(decided)).toEqual({ utkast: 1, skickade: 5, vunna: 1, avslutade: 1, alla: 8 });
    // Without sent-quote data (flag off) nothing moves.
    expect(tabCounts(threads)).toEqual({ utkast: 1, skickade: 2, vunna: 1, avslutade: 0, alla: 4 });
  });

  it('returns to Skickade when a new version is the latest sent one', () => {
    const rows = latestSentQuotes([
      { thread_id: 't', quote_nr: '100', quote_version: 1, decision: 'declined', opened_at: null, decided_at: '2026-12-03T10:20:00Z', decided_reason: 'För dyrt', created_at: '2026-12-01T08:00:00Z' },
      { thread_id: 't', quote_nr: '100', quote_version: 2, decision: 'pending', opened_at: null, decided_at: null, decided_reason: null, created_at: '2026-12-05T08:00:00Z' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.quote_version).toBe(2);
    expect(quoteTab({ ...thread('t', 'skickad', true, 1), sentQuote: sq(rows[0]!.decision, { version: 2 }) })).toBe('skickade');
    expect(quoteTab({ ...thread('t', 'skickad', true, 1), sentQuote: sq('declined') })).toBe('avslutade');
  });

  it('leaves declined quotes out of the sent figures and counts them on their own', () => {
    const s = quoteSummary(decided, new Map(), new Date('2026-12-15T12:00:00Z'));
    expect(s.openCount).toBe(5);
    expect(s.openTotal).toBe([1, 2, 6, 7, 8].reduce((sum, i) => sum + calc(decided[i]!.q!).betala, 0));
    expect(s.declinedCount).toBe(1);
    expect(quoteSummary(threads, new Map()).declinedCount).toBe(0);
  });

  it('words the decline time', () => {
    expect(declinedLabel('2026-12-03T10:20:00Z', new Date('2026-12-15T12:00:00Z'))).toBe('avböjd 3 dec 11:20');
    expect(declinedLabel(null)).toBe('avböjd');
  });

  it('shows the Avslutade tab, pills, reason, figure and row buttons with the flag on', () => {
    fx.threads = decided;
    fx.workspace = realWorkspace(true);
    const view = render(<OfferterV2 />);
    expect(view.getAllByRole('tab').map(t => t.textContent)).toEqual(['Utkast 1', 'Skickade 5', 'Vunna 1', 'Avslutade 1', 'Alla 8']);
    const figure = view.getByText('Avböjda').parentElement!;
    expect(figure.textContent).toContain('1');
    expect(view.getByText('Skickade, väntar på svar').parentElement!.textContent).toContain('5 offerter');
    fireEvent.click(view.getByRole('tab', { name: /Avslutade/ }));
    const rows = view.getAllByTestId('quote-card');
    expect(rows).toHaveLength(1);
    const row = within(rows[0]!);
    expect(row.getByText('Avböjd')).toHaveClass('v2-pill-risk');
    expect(rows[0]!.textContent).toMatch(/avböjd 3 dec(\s2026)? 11:20/);
    expect(row.getByText('Vi valde en annan firma')).toBeTruthy();
    fireEvent.click(row.getByRole('button', { name: 'Följ upp' }));
    expect(fx.select).toHaveBeenCalledWith('6');
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/inkorg' });
    expect(row.getByRole('button', { name: 'Inkorgen' })).toBeTruthy();
    fireEvent.click(view.getByRole('tab', { name: /Skickade/ }));
    const sent = view.getAllByTestId('quote-card');
    expect(sent.map(r => within(r).getByRole('heading').textContent)).toEqual(['Jobb 2', 'Jobb 3', 'Jobb 7', 'Jobb 8', 'Jobb 9']);
    expect(within(sent[2]!).getByText('Går vidare')).toHaveClass('v2-pill-ok');
    expect(within(sent[3]!).queryByText('Avböjd')).toBeNull();
  });

  it('has no Avslutade tab and no declined figure with the flag off', () => {
    fx.threads = threads;
    fx.workspace = realWorkspace(false);
    const view = render(<OfferterV2 />);
    expect(view.getAllByRole('tab').map(t => t.textContent)).toEqual(['Utkast 1', 'Skickade 2', 'Vunna 1', 'Alla 4']);
    expect(view.queryByText('Avböjda')).toBeNull();
  });
});

describe('Offerter v2', () => {
  it('filters each tab by quote state', () => {
    expect(filterQuotes(threads, 'utkast').map(t => t.id)).toEqual(['1']);
    expect(filterQuotes(threads, 'skickade').map(t => t.id)).toEqual(['2', '3']);
    expect(filterQuotes(threads, 'vunna').map(t => t.id)).toEqual(['4']);
    expect(filterQuotes(threads, 'alla').map(t => t.id)).toEqual(['1', '2', '3', '4']);
  });

  it('sums sent and won-this-month totals with calc', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const meta = quoteMetaFromData({ messages: [], audit: [{ event: 'Jobb markerat som vunnet', created_at: '2026-12-02T09:00:00Z', after: { thread_id: '4' } }] });
    const s = quoteSummary(threads, meta, now);
    expect(s.openTotal).toBe(calc(threads[1]!.q!).betala + calc(threads[2]!.q!).betala);
    expect(s.openCount).toBe(2);
    expect(s.wonTotal).toBe(calc(threads[3]!.q!).betala);
    expect(s.wonCount).toBe(1);
    expect(quoteSummary(threads, meta, new Date('2027-01-15T12:00:00Z')).wonCount).toBe(0);
  });

  it('opens on Utkast, and opens the drawer from a card and follows up in the inbox', () => {
    fx.threads = threads;
    const view = render(<OfferterV2 />);
    // Utkast is the start tab; the sent quotes are one tab away.
    expect(view.getByRole('tab', { name: /Utkast/ })).toHaveAttribute('aria-selected', 'true');
    expect(view.getAllByTestId('quote-card')).toHaveLength(1);
    fireEvent.click(view.getByRole('tab', { name: /Skickade/ }));
    const cards = view.getAllByTestId('quote-card');
    expect(cards).toHaveLength(2);
    fireEvent.click(cards[0]!);
    expect(fx.openDrawer).toHaveBeenCalledWith('2');
    fireEvent.click(within(cards[1]!).getByRole('button', { name: 'Följ upp' }));
    expect(fx.select).toHaveBeenCalledWith('3');
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/inkorg' });
    expect(fx.openDrawer).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByRole('tab', { name: /Utkast/ }));
    expect(view.getAllByTestId('quote-card')).toHaveLength(1);
    expect(view.queryByRole('button', { name: 'Följ upp' })).toBeNull();
  });

  it('opens the conversation in Inkorgen from a card', () => {
    fx.threads = threads;
    const view = render(<OfferterV2 />);
    fireEvent.click(within(view.getAllByTestId('quote-card')[0]!).getByRole('button', { name: 'Inkorgen' }));
    expect(fx.select).toHaveBeenCalledWith('1');
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/inkorg' });
    expect(fx.openDrawer).not.toHaveBeenCalled();
  });

  it('sums the drafts among the key figures and lists quotes as rows, with no cards-per-row control', () => {
    fx.threads = threads;
    const view = render(<OfferterV2 />);
    const figure = view.getByText('Utkast att granska').parentElement!;
    expect(figure.textContent).toContain(kr(calc(threads[0]!.q!).betala));
    expect(figure.textContent).toContain('1 offert');
    fireEvent.click(view.getByRole('tab', { name: /Alla/ }));
    expect(view.getAllByTestId('quote-card').map(row => within(row).getByRole('heading').textContent)).toEqual(['Jobb 1', 'Jobb 2', 'Jobb 3', 'Jobb 4']);
    expect(view.queryByRole('button', { name: /^Kort per rad:/ })).toBeNull();
  });
});
