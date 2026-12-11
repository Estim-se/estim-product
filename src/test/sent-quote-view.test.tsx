// The Inbox box under a sent quote message (server flag SENT_QUOTE_VIEW, off by default).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import type { Message as InboxMessage, Thread } from '@/data/inbox';
import { Message } from '@/components/estim/message';
import { WorkspaceContext } from '@/components/estim/workspace-context';
import { calc, kr, type Quote } from '@/lib/quote';
import { isSentQuoteViewFlagOn, toSentQuoteView, type SentQuoteForMessage } from '@/lib/sent-quote';
import { loadSentQuoteForMessage } from '@/lib/sent-quote-view.server';
import { getSentQuoteForMessage } from '@/lib/sent-quote-view.functions';
import { getQuoteProfileSettings } from '@/lib/quote-settings.functions';

const readMock = vi.fn<(input: { data: { messageId: string } }) => Promise<SentQuoteForMessage>>();
const otherMock = vi.fn();
vi.mock('@tanstack/react-start', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-start')>('@tanstack/react-start');
  return {
    ...actual,
    useServerFn: (fn: unknown) =>
      fn === getSentQuoteForMessage
        ? readMock
        : fn === getQuoteProfileSettings
          ? () => Promise.resolve({ enabled: true, profile: {} })
          : otherMock,
  };
});

const CID = '11111111-1111-4111-8111-111111111111';
const TID = '33333333-3333-4333-8333-333333333333';
const MID = '44444444-4444-4444-8444-444444444444';

// The conversation's latest quote version: changed after the message was sent (3 h at 900 kr).
const latest: Quote = {
  nr: '1042',
  owners: 1,
  addOn: false,
  prisform: 'fast',
  lines: [{ t: 'Byte av elcentral', typ: 'arbete', q: 3, u: 'h', p: 900, rot: false }],
} as Quote;
// Testing Library collapses the non-breaking spaces in an amount when it reads the page.
const shown = (n: number) => kr(n).replace(/\s/g, ' ');
const latestPrice = shown(calc(latest).betala);

// What the customer was sent.
const sentRow = (over: Record<string, unknown> = {}) => ({
  quote_nr: '1042',
  quote_version: 1,
  prisform: 'fast',
  pdf_path: `${CID}/1042-v1.pdf`,
  accepted_pdf_path: null,
  snapshot: {
    version: 1,
    job: 'Byte av elcentral',
    lines: [
      { t: 'Byte av elcentral', typ: 'arbete', q: 1, u: 'h', p: 900, rot: false },
      { t: 'Jordfelsbrytare', typ: 'material', q: 2, u: 'st', p: 450, rot: false },
      { t: 'Tillval laddbox', typ: 'material', q: 1, u: 'st', p: 9000, rot: false, opt: true },
    ],
    totals: { exkl: 1800, moms: 450, inkl: 2250, arb: 900, mat: 900, av: 0, betala: 2250 },
  },
  ...over,
});
const sentPrice = shown(2250);

const thread: Thread = {
  id: TID, name: 'Anna', ini: 'A', ch: 'email', chs: ['email'], time: '10:00', place: '', addr: '—', phone: '—',
  email: 'anna@kund.se', job: 'Byte av elcentral', status: 'svar', read: true, autopilot: false, waWin: false,
  msgs: [], asks: [], facts: [], why: '', att: [], events: [], q: latest,
};
const message = { id: MID, from: 'ai', ch: 'email', text: 'Här kommer offerten.', time: '10:00', quote: true } as InboxMessage;

function renderBox({ client = true, portal = false }: { client?: boolean; portal?: boolean } = {}) {
  const workspace = { mode: 'real', data: { company: { name: 'Firma AB' }, quotePortal: portal } } as never;
  const cardThread: Thread = portal ? {
    ...thread,
    sentQuote: { nr: '1042', version: 1, decision: 'pending', openedAt: null, decidedAt: null, reason: null, messageId: MID, expiresAt: '2099-01-01T00:00:00Z' },
  } : thread;
  const tree = (
    <WorkspaceContext.Provider value={workspace}>
      <Message message={message} thread={cardThread} />
    </WorkspaceContext.Provider>
  );
  return render(client ? <QueryClientProvider client={new QueryClient()}>{tree}</QueryClientProvider> : tree);
}

/** Today's box: the latest version's price, no chevron, and the PDF button under QUOTE_DELIVERY. */
async function expectTodaysBox() {
  expect(screen.getByText(latestPrice)).toBeTruthy();
  expect(screen.queryByText(sentPrice)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Visa skickade rader' })).toBeNull();
  expect(await screen.findByRole('button', { name: 'Öppna PDF' })).toBeTruthy();
}

afterEach(() => {
  cleanup();
  readMock.mockReset();
  otherMock.mockReset();
});

describe('sent quote box in Inbox', () => {
  it('shows the price the customer got, not the changed quote', async () => {
    expect(latestPrice).not.toBe(sentPrice);
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    renderBox();
    expect(await screen.findByText(sentPrice)).toBeTruthy();
    expect(screen.queryByText(latestPrice)).toBeNull();
    expect(readMock).toHaveBeenCalledWith({ data: { messageId: MID } });
  });

  it('folds out the sent lines with the chevron', async () => {
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    renderBox();
    const chevron = await screen.findByRole('button', { name: 'Visa skickade rader' });
    expect(chevron.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Jordfelsbrytare · 2 st')).toBeNull();
    fireEvent.click(chevron);
    expect(screen.getByText('Byte av elcentral · 1 h')).toBeTruthy();
    expect(screen.getByText('Jordfelsbrytare · 2 st')).toBeTruthy();
    expect(screen.getAllByText(shown(900))).toHaveLength(2);
    expect(screen.getByText('Kunden betalar').nextElementSibling?.textContent?.replace(/\s/g, ' ')).toBe(sentPrice);
    expect(screen.queryByText(/Tillval laddbox/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dölj skickade rader' }));
    expect(screen.queryByText('Jordfelsbrytare · 2 st')).toBeNull();
  });

  it('lists the add-on when the customer was sent it, so the lines add up to the total', async () => {
    const row = sentRow();
    const withAddOn = sentRow({ snapshot: { ...(row.snapshot as object), add_on: true, totals: { exkl: 10800, moms: 2700, inkl: 13500, arb: 900, mat: 9900, av: 0, betala: 13500 } } });
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(withAddOn) });
    renderBox();
    fireEvent.click(await screen.findByRole('button', { name: 'Visa skickade rader' }));
    expect(screen.getByText('Tillval laddbox · 1 st')).toBeTruthy();
    expect(screen.getByText('Kunden betalar').nextElementSibling?.textContent?.replace(/\s/g, ' ')).toBe(shown(13500));
  });

  it('toggles the sent lines from the title, job, amount and empty card space', async () => {
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    const { container } = renderBox();
    await screen.findByText(sentPrice);
    const card = container.querySelector('.qcard');
    if (!card) throw new Error('Sent quote card missing');
    for (const target of [screen.getByText('Offert #1042'), screen.getByText('Byte av elcentral'), screen.getByText(sentPrice), card]) {
      fireEvent.click(target);
      expect(screen.getByText('Jordfelsbrytare · 2 st')).toBeTruthy();
      fireEvent.click(target);
      expect(screen.queryByText('Jordfelsbrytare · 2 st')).toBeNull();
    }
  });

  it('opens the PDF without toggling the sent lines', async () => {
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    const tab = { opener: null, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    otherMock.mockResolvedValue({ url: 'https://example.test/quote.pdf' });
    try {
      renderBox();
      // Wait for the snapshot: the initial latest-version card is replaced when the read finishes.
      // A button returned from that old card can be detached before fireEvent.click runs.
      await screen.findByText(sentPrice);
      fireEvent.click(await screen.findByRole('button', { name: 'Öppna PDF' }));
      await waitFor(() => expect(tab.location.href).toBe('https://example.test/quote.pdf'));
      expect(otherMock).toHaveBeenCalledWith({ data: { messageId: MID } });
      expect(screen.queryByText('Jordfelsbrytare · 2 st')).toBeNull();
      fireEvent.click(screen.getByText('Offert #1042'));
      fireEvent.click(screen.getByRole('button', { name: 'Öppna PDF' }));
      expect(screen.getByText('Jordfelsbrytare · 2 st')).toBeTruthy();
    } finally {
      open.mockRestore();
    }
  });

  it('keeps the card open after a drag and closes on the next click without dragging', async () => {
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    renderBox();
    await screen.findByText(sentPrice);
    const title = screen.getByText('Offert #1042');
    fireEvent.click(title);
    fireEvent.pointerDown(title);
    fireEvent.dragStart(screen.getByText('Jordfelsbrytare · 2 st'));
    fireEvent.click(title);
    expect(screen.getByText('Jordfelsbrytare · 2 st')).toBeTruthy();
    fireEvent.click(title);
    expect(screen.queryByText('Jordfelsbrytare · 2 st')).toBeNull();
  });

  it('keeps the card open when a long press selects text, then allows an ordinary click', async () => {
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    renderBox();
    await screen.findByText(sentPrice);
    const title = screen.getByText('Offert #1042');
    fireEvent.click(title);
    const selection = window.getSelection();
    if (!selection) throw new Error('Selection unavailable');
    selection.removeAllRanges();
    fireEvent.pointerDown(title);
    const range = document.createRange();
    range.selectNodeContents(screen.getByText('Jordfelsbrytare · 2 st'));
    selection.addRange(range);
    fireEvent.pointerUp(title);
    fireEvent.click(title);
    expect(screen.getByText('Jordfelsbrytare · 2 st')).toBeTruthy();
    fireEvent.pointerDown(title);
    selection.removeAllRanges();
    fireEvent.pointerUp(title);
    fireEvent.click(title);
    expect(screen.queryByText('Jordfelsbrytare · 2 st')).toBeNull();
  });

  it('asks to withdraw without toggling the sent lines or withdrawing immediately', async () => {
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    renderBox({ portal: true });
    await screen.findByText(sentPrice);
    fireEvent.click(screen.getByRole('button', { name: 'Dra in offert' }));
    await screen.findByRole('alertdialog');
    expect(screen.queryByText('Jordfelsbrytare · 2 st')).toBeNull();
    expect(otherMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Avbryt' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(screen.getByText('Offert #1042'));
    fireEvent.click(screen.getByRole('button', { name: 'Dra in offert' }));
    await screen.findByRole('alertdialog');
    expect(screen.getByText('Jordfelsbrytare · 2 st')).toBeTruthy();
    expect(otherMock).not.toHaveBeenCalled();
  });

  it('shows Öppna PDF only when the message has a stored PDF', async () => {
    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow()) });
    renderBox();
    await screen.findByText(sentPrice);
    expect(await screen.findByRole('button', { name: 'Öppna PDF' })).toBeTruthy();
    cleanup();

    readMock.mockResolvedValue({ enabled: true, sent: toSentQuoteView(sentRow({ pdf_path: '', accepted_pdf_path: null })) });
    renderBox();
    await screen.findByText(sentPrice);
    // Give the PDF button's own flag read time to answer: it must still not appear.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'Öppna PDF' })).toBeNull();
  });

  it("falls back to today's box when the message has no sent_quotes row", async () => {
    readMock.mockResolvedValue({ enabled: true, sent: null });
    renderBox();
    await waitFor(() => expect(readMock).toHaveBeenCalledTimes(1));
    await expectTodaysBox();
  });

  it("falls back to today's box when the read fails, without retrying", async () => {
    readMock.mockRejectedValue(new Error('Den skickade offerten kunde inte läsas.'));
    renderBox();
    await waitFor(() => expect(readMock).toHaveBeenCalledTimes(1));
    await expectTodaysBox();
    await new Promise((r) => setTimeout(r, 20));
    expect(readMock).toHaveBeenCalledTimes(1);
  });

  it('is unchanged with the flag off, and asks once per visit', async () => {
    readMock.mockResolvedValue({ enabled: false });
    const workspace = { mode: 'real', data: { company: { name: 'Firma AB' } } } as never;
    const client = new QueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <WorkspaceContext.Provider value={workspace}>
          <Message message={message} thread={thread} />
        </WorkspaceContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(readMock).toHaveBeenCalledTimes(1));
    await expectTodaysBox();
    const flagOffHtml = first.container.querySelector('.qcard')?.outerHTML;
    cleanup();

    // The same markup as without the feature at all (no query client: the box cannot ask).
    const plain = renderBox({ client: false });
    expect(plain.container.querySelector('.qcard')?.outerHTML.replace(/<div class="mt8"><button.*<\/button><\/div>/, '')).toBe(
      flagOffHtml?.replace(/<div class="mt8"><button.*<\/button><\/div>/, ''),
    );
    cleanup();

    // Another message in the same visit does not ask again.
    render(
      <QueryClientProvider client={client}>
        <WorkspaceContext.Provider value={workspace}>
          <Message message={{ ...message, id: '55555555-5555-4555-8555-555555555555' }} thread={thread} />
        </WorkspaceContext.Provider>
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(readMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(latestPrice)).toBeTruthy();
  });
});

describe('getSentQuoteForMessage read', () => {
  function fakeDb(answer: { data: unknown; error: { code?: string } | null }) {
    const calls: { table: string; columns: string; filters: [string, unknown][] }[] = [];
    const db = {
      from(table: string) {
        const call = { table, columns: '', filters: [] as [string, unknown][] };
        calls.push(call);
        const builder = {
          select(columns: string) { call.columns = columns; return builder; },
          eq(column: string, value: unknown) { call.filters.push([column, value]); return builder; },
          maybeSingle: () => Promise.resolve(answer),
        };
        return builder;
      },
    };
    return { db: db as unknown as SupabaseClient<Database>, calls };
  }
  const ON = { SENT_QUOTE_VIEW: 'true' };

  it('is off by default and only true or 1 turns it on', () => {
    expect([undefined, null, '', '0', 'false', 'on', 'yes'].map(isSentQuoteViewFlagOn)).toEqual(Array(7).fill(false));
    expect(['true', ' TRUE ', '1'].map(isSentQuoteViewFlagOn)).toEqual([true, true, true]);
  });

  it('does not read anything with the flag off', async () => {
    const { db, calls } = fakeDb({ data: sentRow(), error: null });
    expect(await loadSentQuoteForMessage(db, MID, {})).toEqual({ enabled: false });
    expect(calls).toEqual([]);
  });

  it("reads only that message's row and returns the sent price, lines and PDF presence", async () => {
    const { db, calls } = fakeDb({ data: sentRow(), error: null });
    const answer = await loadSentQuoteForMessage(db, MID, ON);
    expect(calls).toEqual([
      { table: 'sent_quotes', columns: 'quote_nr,quote_version,prisform,snapshot,pdf_path,accepted_pdf_path', filters: [['message_id', MID]] },
    ]);
    expect(answer).toEqual({
      enabled: true,
      sent: {
        nr: '1042', version: 1, prisform: 'fast', job: 'Byte av elcentral', betala: 2250, av: 0, hasPdf: true, addOn: false,
        lines: [
          { t: 'Byte av elcentral', q: 1, u: 'h', p: 900 },
          { t: 'Jordfelsbrytare', q: 2, u: 'st', p: 450 },
          { t: 'Tillval laddbox', q: 1, u: 'st', p: 9000, opt: true },
        ],
      },
    });
    // The stored path itself never leaves the server.
    expect(JSON.stringify(answer)).not.toContain(CID);
  });

  it('answers no row for a message without one, a missing table and an unreadable snapshot', async () => {
    const none = { enabled: true, sent: null };
    expect(await loadSentQuoteForMessage(fakeDb({ data: null, error: null }).db, MID, ON)).toEqual(none);
    expect(await loadSentQuoteForMessage(fakeDb({ data: null, error: { code: 'PGRST205' } }).db, MID, ON)).toEqual(none);
    const broken = sentRow({ snapshot: { lines: [{ t: 'X', q: '1', u: 'h', p: 900 }], totals: { betala: 900, av: 0 } } });
    expect(await loadSentQuoteForMessage(fakeDb({ data: broken, error: null }).db, MID, ON)).toEqual(none);
    expect(toSentQuoteView(sentRow({ snapshot: { lines: [], totals: {} } }))).toBeNull();
  });

  it('fails on any other read error, without customer data in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(loadSentQuoteForMessage(fakeDb({ data: null, error: { code: '57014' } }).db, MID, ON)).rejects.toThrow(
      'Den skickade offerten kunde inte läsas.',
    );
    expect(warn).toHaveBeenCalledWith('[sent-quote-view]', { code: '57014' });
    warn.mockRestore();
  });
});
