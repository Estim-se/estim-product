// "Dra in offert" (server flag QUOTE_PORTAL): the answers of estim_withdraw_sent_quote, the button on the sent quote
// card in Inkorgen, the status Återkallad and the customer's quote page.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import type { Message as InboxMessage, Thread } from '@/data/inbox';
import { Message } from '@/components/estim/message';
import { QuotePortalPage } from '@/components/estim/quote-portal-page';
import { WorkspaceContext } from '@/components/estim/workspace-context';
import type { SentQuoteSnapshot } from '@/lib/quote-delivery-flag';
import { sanitizePortalLookup } from '@/lib/quote-portal';
import { getPortalQuote } from '@/lib/quote-portal.functions';
import { getQuoteProfileSettings } from '@/lib/quote-settings.functions';
import { canWithdrawSentQuote, parseWithdrawAnswer, withdrawMessage, type WithdrawResult } from '@/lib/quote-withdraw';
import { withdrawSentQuote } from '@/lib/quote-withdraw.functions';
import { withdrawSentQuoteForMessage } from '@/lib/quote-withdraw.server';
import { quoteTab } from '@/lib/quotes-overview';
import { latestSentQuotes, toSentQuote, type SentQuote, type SentQuoteRow } from '@/lib/sent-quote';
import { getSentQuoteForMessage } from '@/lib/sent-quote-view.functions';
import { quoteState, quoteUiStatus } from '@/lib/ui-status';

const withdrawMock = vi.fn<(input: { data: { messageId: string } }) => Promise<WithdrawResult>>();
const portalMock = vi.fn();
const otherMock = vi.fn();
vi.mock('@tanstack/react-start', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-start')>('@tanstack/react-start');
  return {
    ...actual,
    useServerFn: (fn: unknown) =>
      fn === withdrawSentQuote
        ? withdrawMock
        : fn === getPortalQuote
          ? portalMock
          : fn === getSentQuoteForMessage
            ? () => Promise.resolve({ enabled: false })
            : fn === getQuoteProfileSettings
              ? () => Promise.resolve({ enabled: true, profile: {} })
              : otherMock,
  };
});

const TID = '33333333-3333-4333-8333-333333333333';
const MID = '44444444-4444-4444-8444-444444444444';
const OLD_MID = '55555555-5555-4555-8555-555555555555';
const SQID = '66666666-6666-4666-8666-666666666666';
const ON = { QUOTE_PORTAL: 'true' };
const NOW = Date.parse('2026-12-09T12:00:00Z');

const sq = (over: Partial<SentQuote> = {}): SentQuote => ({
  nr: '1042', version: 1, decision: 'pending', openedAt: null, decidedAt: null, reason: null,
  messageId: MID, expiresAt: '2099-01-01T00:00:00Z', ...over,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the answers of estim_withdraw_sent_quote', () => {
  it('reads ok and every reason, and never takes an unexpected answer for a success', () => {
    expect(parseWithdrawAnswer({ ok: true, id: SQID, decision: 'withdrawn' })).toEqual({ ok: true });
    for (const reason of ['not_found', 'busy', 'superseded', 'expired'] as const) {
      expect(parseWithdrawAnswer({ ok: false, reason })).toEqual({ ok: false, reason });
    }
    expect(parseWithdrawAnswer({ ok: false, reason: 'already_decided', decision: 'accepted' })).toEqual({ ok: false, reason: 'already_decided', decision: 'accepted' });
    for (const odd of [null, 'ok', [], {}, { ok: 'true' }, { ok: false }, { ok: false, reason: 'something_new' }]) {
      expect(parseWithdrawAnswer(odd)).toEqual({ ok: false, reason: 'failed' });
    }
  });

  it('has a short Swedish message for each answer and asks to try again when busy', () => {
    expect(withdrawMessage({ ok: true })).toBe('Offerten har dragits in.');
    expect(withdrawMessage({ ok: false, reason: 'not_found' })).toBe('Offerten hittades inte.');
    expect(withdrawMessage({ ok: false, reason: 'busy' })).toBe('Offerten används just nu. Försök igen om en stund.');
    expect(withdrawMessage({ ok: false, reason: 'already_decided', decision: 'declined' })).toBe('Kunden har redan svarat på offerten.');
    expect(withdrawMessage({ ok: false, reason: 'already_decided', decision: 'withdrawn' })).toBe('Offerten är redan indragen.');
    expect(withdrawMessage({ ok: false, reason: 'superseded' })).toBe('Offerten har ersatts av en nyare version.');
    expect(withdrawMessage({ ok: false, reason: 'expired' })).toBe('Offertens giltighetstid har gått ut.');
    expect(withdrawMessage({ ok: false, reason: 'failed' })).toBe('Offerten kunde inte dras in. Försök igen.');
  });
});

type Call = { table: string; columns: string; filters: [string, unknown][] } | { rpc: string; args: unknown };
function fakeDb(row: { data: { id: string } | null; error: { code?: string } | null }, answer: { data: unknown; error: { code?: string } | null } = { data: null, error: null }) {
  const calls: Call[] = [];
  const db = {
    from: (table: string) => ({
      select: (columns: string) => {
        const call = { table, columns, filters: [] as [string, unknown][] };
        calls.push(call);
        const q = {
          eq: (col: string, val: unknown) => {
            call.filters.push([col, val]);
            return q;
          },
          maybeSingle: () => Promise.resolve(row),
        };
        return q;
      },
    }),
    rpc: (name: string, args: unknown) => {
      calls.push({ rpc: name, args });
      return Promise.resolve(answer);
    },
  } as unknown as SupabaseClient<Database>;
  return { db, calls };
}

describe('withdrawSentQuoteForMessage', () => {
  it('does nothing with QUOTE_PORTAL off', async () => {
    const { db, calls } = fakeDb({ data: { id: SQID }, error: null });
    expect(await withdrawSentQuoteForMessage(db, MID, {})).toEqual({ ok: false, reason: 'disabled' });
    expect(calls).toEqual([]);
  });

  it("finds the message's sent quote and withdraws exactly that one", async () => {
    const { db, calls } = fakeDb({ data: { id: SQID }, error: null }, { data: { ok: true, id: SQID, decision: 'withdrawn' }, error: null });
    expect(await withdrawSentQuoteForMessage(db, MID, ON)).toEqual({ ok: true });
    expect(calls).toEqual([
      { table: 'sent_quotes', columns: 'id', filters: [['message_id', MID]] },
      { rpc: 'estim_withdraw_sent_quote', args: { p_sent_quote_id: SQID } },
    ]);
  });

  it('answers not_found without calling the function when the message has no sent quote', async () => {
    const { db, calls } = fakeDb({ data: null, error: null });
    expect(await withdrawSentQuoteForMessage(db, MID, ON)).toEqual({ ok: false, reason: 'not_found' });
    expect(calls).toHaveLength(1);
  });

  it("passes on each of the function's refusals", async () => {
    for (const refusal of [
      { ok: false, reason: 'not_found' },
      { ok: false, reason: 'busy' },
      { ok: false, reason: 'already_decided', decision: 'accepted' },
      { ok: false, reason: 'superseded' },
      { ok: false, reason: 'expired' },
    ]) {
      const { db } = fakeDb({ data: { id: SQID }, error: null }, { data: refusal, error: null });
      expect(await withdrawSentQuoteForMessage(db, MID, ON)).toEqual(refusal);
    }
  });

  it('reports a failed read or call as failed, never as withdrawn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const read = fakeDb({ data: null, error: { code: '42501' } });
    expect(await withdrawSentQuoteForMessage(read.db, MID, ON)).toEqual({ ok: false, reason: 'failed' });
    expect(read.calls).toHaveLength(1);
    const call = fakeDb({ data: { id: SQID }, error: null }, { data: null, error: { code: '42501' } });
    expect(await withdrawSentQuoteForMessage(call.db, MID, ON)).toEqual({ ok: false, reason: 'failed' });
    // The log lines carry no message or quote id.
    expect(JSON.stringify(warn.mock.calls)).not.toContain(MID);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SQID);
    warn.mockRestore();
  });
});

describe('when "Dra in offert" is offered', () => {
  it('only for a pending, unexpired version whose message is known', () => {
    expect(canWithdrawSentQuote(sq(), NOW)).toBe(true);
    expect(canWithdrawSentQuote(undefined, NOW)).toBe(false);
    for (const decision of ['accepted', 'proceeded', 'declined', 'withdrawn']) expect(canWithdrawSentQuote(sq({ decision }), NOW)).toBe(false);
    expect(canWithdrawSentQuote(sq({ expiresAt: '2026-12-09T11:59:59Z' }), NOW)).toBe(false);
    const { messageId: _none, ...unknownMessage } = sq();
    expect(canWithdrawSentQuote(unknownMessage, NOW)).toBe(false);
  });
});

const quote = { nr: '1042', owners: 1, addOn: false, prisform: 'fast', lines: [{ t: 'Byte av elcentral', typ: 'arbete', q: 3, u: 'h', p: 900, rot: false }] } as NonNullable<Thread['q']>;
const baseThread: Thread = {
  id: TID, name: 'Anna', ini: 'A', ch: 'email', chs: ['email'], time: '10:00', place: '', addr: '—', phone: '—',
  email: 'anna@kund.se', job: 'Byte av elcentral', status: 'skickad', read: true, autopilot: false, waWin: false,
  msgs: [], asks: [], facts: [], why: '', att: [], events: [], q: quote,
};
const message = (id: string) => ({ id, from: 'ai', ch: 'email', text: 'Här kommer offerten.', time: '10:00', quote: true }) as InboxMessage;

function renderCard({ sent = sq(), portal = true, messageId = MID }: { sent?: SentQuote; portal?: boolean; messageId?: string } = {}) {
  const refresh = vi.fn(() => Promise.resolve(undefined));
  const workspace = { mode: 'real', data: { company: { name: 'Firma AB' }, quotePortal: portal }, refresh } as never;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkspaceContext.Provider value={workspace}>
        <Message message={message(messageId)} thread={{ ...baseThread, sentQuote: sent }} />
      </WorkspaceContext.Provider>
    </QueryClientProvider>,
  );
  return { refresh };
}

async function confirmWithdraw() {
  fireEvent.click(await screen.findByRole('button', { name: 'Dra in offert' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain('Dra in offert #1042?');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Dra in offert' }));
}

describe('"Dra in offert" on the sent quote card in Inkorgen', () => {
  it('sits next to Öppna PDF and asks before anything is withdrawn', async () => {
    renderCard();
    const pdf = await screen.findByRole('button', { name: 'Öppna PDF' });
    const button = screen.getByRole('button', { name: 'Dra in offert' });
    expect(pdf.closest('.sent-quote-actions')).toBe(button.closest('.sent-quote-actions'));
    fireEvent.click(button);
    const dialog = await screen.findByRole('alertdialog');
    expect(withdrawMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(withdrawMock).not.toHaveBeenCalled();
  });

  it("withdraws the card's own message after confirmation, says so and reads the workspace again", async () => {
    withdrawMock.mockResolvedValue({ ok: true });
    const { refresh } = renderCard();
    await confirmWithdraw();
    expect(await screen.findByText('Offerten har dragits in.')).toBeTruthy();
    expect(withdrawMock).toHaveBeenCalledTimes(1);
    expect(withdrawMock).toHaveBeenCalledWith({ data: { messageId: MID } });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it.each([
    [{ ok: false, reason: 'not_found' }, 'Offerten hittades inte.', true],
    [{ ok: false, reason: 'busy' }, 'Offerten används just nu. Försök igen om en stund.', false],
    [{ ok: false, reason: 'already_decided', decision: 'accepted' }, 'Kunden har redan svarat på offerten.', true],
    [{ ok: false, reason: 'superseded' }, 'Offerten har ersatts av en nyare version.', true],
    [{ ok: false, reason: 'expired' }, 'Offertens giltighetstid har gått ut.', true],
  ] as [WithdrawResult, string, boolean][])('shows the message for %o', async (answer, text, refreshed) => {
    withdrawMock.mockResolvedValue(answer);
    const { refresh } = renderCard();
    await confirmWithdraw();
    expect((await screen.findByText(text)).getAttribute('role')).toBe('status');
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(refreshed ? 1 : 0));
    // The button stays, so a busy quote can be tried again.
    expect(screen.getByRole('button', { name: 'Dra in offert' })).toBeTruthy();
  });

  it('says it failed when the call itself fails', async () => {
    withdrawMock.mockRejectedValue(new Error('network'));
    renderCard();
    await confirmWithdraw();
    expect(await screen.findByText('Offerten kunde inte dras in. Försök igen.')).toBeTruthy();
  });

  it('is not shown with QUOTE_PORTAL off, on an older version, or once the quote is answered, withdrawn or expired', async () => {
    const hidden = async (opts: Parameters<typeof renderCard>[0]) => {
      renderCard(opts);
      expect(await screen.findByRole('button', { name: 'Öppna PDF' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Dra in offert' })).toBeNull();
      cleanup();
    };
    await hidden({ portal: false });
    await hidden({ messageId: OLD_MID });
    for (const decision of ['accepted', 'proceeded', 'declined', 'withdrawn']) await hidden({ sent: sq({ decision }) });
    await hidden({ sent: sq({ expiresAt: '2020-01-01T00:00:00Z' }) });
  });
});

describe('the status Återkallad', () => {
  const sentThread = { status: 'oppnad', msgs: [{ quote: true }] };

  it('is its own quote state with its own word', () => {
    expect(quoteState(sentThread, 'withdrawn')).toBe('withdrawn');
    expect(quoteUiStatus(sentThread, 'withdrawn')).toEqual({ label: 'Återkallad', tone: 'neutral' });
    // Vunnen still comes from the conversation, and a conversation without a sent quote is still a draft.
    expect(quoteState({ status: 'vunnen', msgs: [{ quote: true }] }, 'withdrawn')).toBe('won');
    expect(quoteState({ status: 'svar', msgs: [] }, 'withdrawn')).toBe('draft');
  });

  it('moves the quote to Avslutade, and a new version sent afterwards brings it back to Skickade', () => {
    const row = (version: number, decision: string, created_at: string, message_id: string): SentQuoteRow => ({
      thread_id: TID, quote_nr: '1042', quote_version: version, decision, opened_at: null,
      decided_at: decision === 'pending' ? null : '2026-12-09T10:00:00Z', decided_reason: null, created_at,
      message_id, expires_at: '2099-01-01T00:00:00Z',
    });
    const withdrawn = row(1, 'withdrawn', '2026-12-08T08:00:00Z', OLD_MID);
    const [only] = latestSentQuotes([withdrawn]);
    const closed = { ...baseThread, msgs: [message(OLD_MID)], sentQuote: toSentQuote(only!) };
    expect(quoteTab(closed)).toBe('avslutade');
    expect(canWithdrawSentQuote(closed.sentQuote, NOW)).toBe(false);

    const [latest] = latestSentQuotes([row(2, 'pending', '2026-12-09T11:00:00Z', MID), withdrawn]);
    const resent = { ...baseThread, msgs: [message(OLD_MID), message(MID)], sentQuote: toSentQuote(latest!) };
    expect(resent.sentQuote).toMatchObject({ version: 2, decision: 'pending', messageId: MID });
    expect(quoteTab(resent)).toBe('skickade');
    expect(quoteUiStatus(resent, resent.sentQuote.decision).label).toBe('Skickad');
    // The new version can be withdrawn in turn.
    expect(canWithdrawSentQuote(resent.sentQuote, NOW)).toBe(true);
  });
});

const SNAP: SentQuoteSnapshot = {
  version: 1, quote_nr: '1004', quote_version: 2, prisform: 'fast', owners: 1, add_on: false,
  issued_at: '2026-12-08T12:00:00.000Z', expires_at: '2027-01-07T12:00:00.000Z', job: 'Elcentral och 4 vägguttag i kök',
  company: { name: 'Estim El AB', email: 'offert@estimel.se', org_nr: '556123-4567', phone: '070-123 45 67', address: 'Storgatan 1, Stockholm', terms_text: 'F-skatt finns.' },
  customer: { name: 'Anna Lind', email: 'anna@example.se', phone: '070-555 44 33', address: 'Sjövägen 4', place: 'Nacka' },
  lines: [{ t: 'Elinstallation', typ: 'arbete', q: 10, u: 'h', p: 650, rot: true }],
  totals: { exkl: 6500, moms: 1625, inkl: 8125, arb: 6500, mat: 0, av: 2437, betala: 5688 },
};
const lookup = (status: string, decision: string) => ({
  status, id: 'sq2', quote_nr: '1004', quote_version: 2, prisform: 'fast', snapshot: SNAP,
  expires_at: SNAP.expires_at, decision, decided_at: decision === 'pending' ? null : '2026-12-09T10:00:00Z', history: [],
});

describe('the customer quote page for a withdrawn quote', () => {
  const TOKEN = 'a'.repeat(64);
  async function renderPortal(status: string, decision: string) {
    const parsed = sanitizePortalLookup(lookup(status, decision));
    if (parsed.status !== 'ok') throw new Error('lookup not accepted');
    portalMock.mockResolvedValue({ enabled: true, status: 'ok', view: parsed.view });
    render(<QuotePortalPage token={TOKEN} />);
    await screen.findByRole('heading', { name: 'Offert #1004' });
    return parsed.view;
  }

  it("accepts the lookup's status withdrawn", () => {
    const parsed = sanitizePortalLookup(lookup('withdrawn', 'withdrawn'));
    expect(parsed.status).toBe('ok');
    expect(parsed.status === 'ok' && parsed.view.status).toBe('withdrawn');
  });

  it('shows the quote and the withdrawn text, without buttons to answer', async () => {
    await renderPortal('withdrawn', 'withdrawn');
    expect(screen.getByText('Offerten har dragits in. Hör av dig till Estim El AB om du har frågor.').getAttribute('role')).toBe('status');
    expect(screen.getByText('Elinstallation')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Godkänn offert' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Avböj' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('still offers the buttons on an open quote', async () => {
    await renderPortal('open', 'pending');
    expect(screen.getByRole('button', { name: 'Godkänn offert' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Avböj' })).toBeTruthy();
    expect(screen.queryByText(/Offerten har dragits in/)).toBeNull();
  });
});
