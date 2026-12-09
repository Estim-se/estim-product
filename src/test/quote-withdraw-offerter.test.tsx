// "Dra in offert" on the rows in Offerter (new look, server flag QUOTE_PORTAL) and the status Återkallad there.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Thread } from '@/data/inbox';
import { WorkspaceContext } from '@/components/estim/workspace-context';
import type { WithdrawResult } from '@/lib/quote-withdraw';
import { withdrawSentQuote } from '@/lib/quote-withdraw.functions';
import { quoteSummary, tabCounts, withdrawnLabel } from '@/lib/quotes-overview';
import type { SentQuote } from '@/lib/sent-quote';

const fx = vi.hoisted(() => ({
  openDrawer: vi.fn(), select: vi.fn(), simNew: vi.fn(), navigate: vi.fn(), withdraw: vi.fn(), other: vi.fn(),
  threads: [] as unknown[], workspace: { mode: 'demo', data: null } as { mode: string; data: unknown },
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: fx.threads }, actions: { openDrawer: fx.openDrawer, select: fx.select, simNew: fx.simNew } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => fx.workspace }));
vi.mock('@tanstack/react-start', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-start')>('@tanstack/react-start');
  return { ...actual, useServerFn: (fn: unknown) => (fn === withdrawSentQuote ? fx.withdraw : fx.other) };
});

import { OfferterV2 } from '@/components/estim/v2/offerter-v2';

const mid = (n: number) => `44444444-4444-4444-8444-44444444444${n}`;
function thread(id: string, status: string, sentQuote?: SentQuote): Thread {
  return {
    id, name: `Kund ${id}`, ini: 'K', ch: 'email', chs: ['email'], time: '10:00', place: 'Borås', addr: '', phone: '', email: '',
    job: `Jobb ${id}`, status, read: true, autopilot: false, waWin: false,
    msgs: [{ from: 'vv', ch: 'email', time: '10:00', text: 'Offert', quote: true }],
    asks: [], facts: [], why: '', att: [], events: [],
    q: { nr: `10${id}`, owners: 1, addOn: false, prisform: 'fast', lines: [{ t: 'Arbete', typ: 'arbete', q: 1, u: 'st', p: 1000, rot: true }] },
    ...(sentQuote ? { sentQuote } : {}),
  };
}
const sq = (n: number, decision: string, over: Partial<SentQuote> = {}): SentQuote => ({
  nr: `10${n}`, version: 1, decision, openedAt: null, decidedAt: decision === 'pending' ? null : '2026-12-03T10:20:00Z', reason: null,
  messageId: mid(n), expiresAt: '2099-01-01T00:00:00Z', ...over,
});
// 1 waits for an answer, 2 is declined, 3 is withdrawn, 4 is Går vidare, 5 has expired, 6 was sent before sent quotes were recorded.
const threads = [
  thread('1', 'skickad', sq(1, 'pending')),
  thread('2', 'oppnad', sq(2, 'declined', { reason: 'För dyrt' })),
  thread('3', 'skickad', sq(3, 'withdrawn')),
  thread('4', 'oppnad', sq(4, 'proceeded')),
  thread('5', 'skickad', sq(5, 'pending', { expiresAt: '2020-01-01T00:00:00Z' })),
  thread('6', 'skickad'),
];

function renderOfferter(quotePortal = true) {
  const refresh = vi.fn(() => Promise.resolve(undefined));
  fx.threads = threads;
  fx.workspace = { mode: 'real', data: { quotePortal, messages: [], audit: [] } };
  const view = render(
    <WorkspaceContext.Provider value={{ ...fx.workspace, refresh } as never}>
      <OfferterV2 />
    </WorkspaceContext.Provider>,
  );
  fireEvent.click(view.getByRole('tab', { name: /Skickade/ }));
  return { view, refresh };
}
const rowOf = (job: string) => within(screen.getByRole('heading', { name: job }).closest('[data-testid="quote-card"]') as HTMLElement);

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.workspace = { mode: 'demo', data: null }; });

describe('Återkallad in Offerter', () => {
  it('counts a withdrawn quote under Avslutade with Avböjd, outside the sent figures and outside Avböjda', () => {
    expect(tabCounts(threads)).toEqual({ utkast: 0, skickade: 4, vunna: 0, avslutade: 2, alla: 6 });
    const s = quoteSummary(threads, new Map());
    expect(s.openCount).toBe(4);
    expect(s.declinedCount).toBe(1);
    expect(withdrawnLabel('2026-12-03T10:20:00Z', new Date('2026-12-15T12:00:00Z'))).toBe('återkallad 3 dec 11:20');
    expect(withdrawnLabel(null)).toBe('återkallad');
  });

  it('lists it under Avslutade with the status Återkallad and when it was withdrawn', () => {
    const { view } = renderOfferter();
    expect(view.getAllByRole('tab').map(t => t.textContent)).toEqual(['Utkast 0', 'Skickade 4', 'Vunna 0', 'Avslutade 2', 'Alla 6']);
    fireEvent.click(view.getByRole('tab', { name: /Avslutade/ }));
    expect(view.getAllByTestId('quote-card').map(r => within(r).getByRole('heading').textContent)).toEqual(['Jobb 2', 'Jobb 3']);
    const row = rowOf('Jobb 3');
    expect(row.getByText('Återkallad')).toHaveClass('v2-pill');
    expect(screen.getByRole('heading', { name: 'Jobb 3' }).closest('[data-testid="quote-card"]')!.textContent).toMatch(/återkallad 3 dec(\s2026)? 11:20/);
    expect(row.queryByRole('button', { name: 'Dra in offert' })).toBeNull();
    expect(rowOf('Jobb 2').getByText('Avböjd')).toBeTruthy();
    expect(rowOf('Jobb 2').queryByRole('button', { name: 'Dra in offert' })).toBeNull();
  });
});

describe('"Dra in offert" on a row in Offerter', () => {
  it('is offered only on a sent quote still waiting for an answer', () => {
    renderOfferter();
    expect(rowOf('Jobb 1').getByRole('button', { name: 'Dra in offert' })).toBeTruthy();
    for (const job of ['Jobb 4', 'Jobb 5', 'Jobb 6']) expect(rowOf(job).queryByRole('button', { name: 'Dra in offert' })).toBeNull();
  });

  it('is not offered with QUOTE_PORTAL off', () => {
    renderOfferter(false);
    expect(screen.queryByRole('button', { name: 'Dra in offert' })).toBeNull();
  });

  it('asks first, then withdraws that sent version, without opening the quote', async () => {
    fx.withdraw.mockResolvedValue({ ok: true } satisfies WithdrawResult);
    const { refresh } = renderOfferter();
    fireEvent.click(rowOf('Jobb 1').getByRole('button', { name: 'Dra in offert' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Dra in offert #101?');
    expect(fx.withdraw).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dra in offert' }));
    await waitFor(() => expect(fx.withdraw).toHaveBeenCalledWith({ data: { messageId: mid(1) } }));
    expect(await screen.findByText('Offerten har dragits in.')).toBeTruthy();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(fx.openDrawer).not.toHaveBeenCalled();
  });

  it('asks the person to try again when the quote is busy', async () => {
    fx.withdraw.mockResolvedValue({ ok: false, reason: 'busy' } satisfies WithdrawResult);
    const { refresh } = renderOfferter();
    fireEvent.click(rowOf('Jobb 1').getByRole('button', { name: 'Dra in offert' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Dra in offert' }));
    expect(await screen.findByText('Offerten används just nu. Försök igen om en stund.')).toBeTruthy();
    expect(rowOf('Jobb 1').getByRole('button', { name: 'Dra in offert' })).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});
