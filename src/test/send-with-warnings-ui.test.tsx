// Send with warnings (flag SEND_WITH_WARNINGS, parts email and whatsapp) in the Inbox and the phone view: a draft that
// waits for review keeps its plain-Swedish lines. With the part on for the thread's channel the button is free for a
// person and the box ends with "Det här svaret skickas inte automatiskt. …" instead of "Se över utkastet."; with the
// part off everything is as before. Hem has its own test in hem.test.tsx; the send itself is checked in
// send-with-warnings.test.ts and on the SQL.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';
import type { RealMutation } from '@/lib/real.schemas';

const fx = vi.hoisted(() => ({
  store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null,
  data: null as Record<string, unknown> | null,
}));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: fx.data, realStore: fx.store, mutate: async () => null }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
vi.mock('@/components/estim/thread-history-hook', () => ({ useThreadHistory: () => {} }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/inkorg' } }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { interpretation: null }, error: null }) }) }) }) },
}));
import { Composer } from '@/components/estim/composer';
import { MobileThread } from '@/components/estim/mobile-thread';
import { REVIEW_NOTE } from '@/lib/warning-text';
import { SEND_WITH_WARNINGS_TEXT } from '@/lib/send-with-warnings';

afterEach(() => { cleanup(); fx.store = null; fx.data = null; });

const TID = '33333333-3333-4333-8333-333333333333';
const DRAFT_TEXT = 'Hej Anna, tack för bilderna. Vi kan komma på tisdag.';
// What write-reply saved: the rules' own texts (one of them with the common misspelling of "Åtaganderegel").
const SAVED_WARNINGS = ['Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments', 'Dokumentvalet är inte tillåtet'];
const PLAIN_LINES = ['Utkastet nämner en tid eller något firman lovat. Kontrollera att det stämmer med samtalet.', 'Ett dokument som AI:n valde kunde inte bifogas.'];

type Parts = Record<string, string[]> | null;
function snapshot(parts: Parts, channel: 'email' | 'wa') {
  return {
    platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 }, profile: null,
    threads: [{ id: TID, company_id: 'c1', customer_id: 'k1', channel, status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: channel === 'wa' ? new Date().toISOString() : null, last_message_at: '2026-12-14T08:00:00Z', created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '070', address: '', place: '' }],
    messages: [],
    quotes: [],
    drafts: [{ thread_id: TID, company_id: 'c1', text: DRAFT_TEXT, variant: 'std', channel, attachments: [], edited: false, warnings: SAVED_WARNINGS, needs_review: true, document_ids: null, created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    moments: [], audit: [], channels: [],
    portalChoices: null, questionLists: null,
    features: parts ? { on: [], parts, testCompany: false, testCompanies: true } : undefined,
  };
}

function setup(parts: Parts, channel: 'email' | 'wa' = 'email') {
  const store = createRealStore();
  const write = vi.fn(async (_input: RealMutation) => ({ id: null }));
  const reload = vi.fn(async () => {});
  // Where the store hands a sent reply: one call per send.
  const delivery = vi.fn(async (_id: string) => ({ sent: true, error: null }));
  store.connect(write, reload);
  store.connectDelivery(delivery);
  store.connectAi({ interpret: vi.fn(async () => null as unknown), write: vi.fn(async () => null as unknown) });
  const data = snapshot(parts, channel);
  store.hydrate(data as never);
  fx.store = store;
  fx.data = data;
  return { store, write, reload, delivery };
}

function Live({ mobile = false }: { mobile?: boolean }) {
  const state = useSyncExternalStore(fx.store!.subscribe, fx.store!.getSnapshot);
  const thread = state.threads[0];
  if (!thread) return null;
  return mobile ? <MobileThread thread={thread} /> : <Composer thread={thread} />;
}

// The composer's button says "Skicka" and sends with one tap (plan item 3); the phone view has its own single button.
const button = (mobile = false) => screen.getByRole('button', { name: mobile ? /Godkänn och skicka/ : 'Skicka' }) as HTMLButtonElement;
/** The warning box above the draft, found by its last line: its lines in order. */
function boxLines(lastLine: string) {
  const box = screen.getByText(lastLine).closest('.flag')!;
  return Array.from(box.querySelectorAll('.cmp-warn-line')).map(line => line.textContent);
}

describe('send with warnings in the Inbox', () => {
  it('is locked as before with the part off: the lines, then "Se över utkastet." and a disabled button that says why', () => {
    // Without TEST_COMPANY on and no live part the workspace carries no features at all; another flag's part changes nothing.
    for (const parts of [null, { QUESTION_LIST: ['email'] }] as Parts[]) {
      cleanup();
      setup(parts);
      render(<Live />);
      expect(boxLines(REVIEW_NOTE)).toEqual([...PLAIN_LINES, REVIEW_NOTE]);
      expect(button().disabled).toBe(true);
      expect(button().getAttribute('aria-describedby')).toBe(`send-why-${TID}`);
      expect(screen.getByRole('tooltip').textContent).toBe('Avstängd: ändra texten enligt varningen innan du skickar.');
      expect(screen.queryByText(SEND_WITH_WARNINGS_TEXT.open)).toBeNull();
    }
  });

  it('frees the button for a person with the part on for the channel; the lines stay and the box says the reply is not sent automatically', () => {
    setup({ SEND_WITH_WARNINGS: ['email'] });
    render(<Live />);
    expect(button().disabled).toBe(false);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(boxLines(SEND_WITH_WARNINGS_TEXT.open)).toEqual([...PLAIN_LINES, SEND_WITH_WARNINGS_TEXT.open]);
    expect(screen.queryByText(REVIEW_NOTE)).toBeNull();
    // The draft is still the AI's, unedited, and the rules' own texts are never shown.
    expect(fx.store!.getSnapshot().drafts[TID]).toMatchObject({ text: DRAFT_TEXT, edited: false, review: true });
    expect(screen.queryByText(/Åtagenderegel|Dokumentvalet/)).toBeNull();
    expect((screen.getByLabelText('AI-förslag till svar') as HTMLTextAreaElement).value).toBe(DRAFT_TEXT);
  });

  it('sends the waiting draft with one tap on "Skicka", and nothing before the tap', async () => {
    const { delivery } = setup({ SEND_WITH_WARNINGS: ['email'] });
    render(<Live />);
    expect(screen.queryByRole('button', { name: /Godkänn/ })).toBeNull();
    expect(delivery).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button()); });
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(delivery).toHaveBeenCalledWith(TID);
    // With the part off the same tap is refused: the button stays disabled, so nothing reaches the send.
    cleanup();
    const locked = setup(null);
    render(<Live />);
    await act(async () => { fireEvent.click(button()); });
    expect(locked.delivery).not.toHaveBeenCalled();
  });

  it('needs the part of the thread\'s own channel ("wa" is WhatsApp)', () => {
    setup({ SEND_WITH_WARNINGS: ['email'] }, 'wa');
    render(<Live />);
    expect(button().disabled).toBe(true);
    expect(boxLines(REVIEW_NOTE)).toEqual([...PLAIN_LINES, REVIEW_NOTE]);
    cleanup();
    setup({ SEND_WITH_WARNINGS: ['whatsapp'] }, 'wa');
    render(<Live />);
    expect(button().disabled).toBe(false);
    expect(boxLines(SEND_WITH_WARNINGS_TEXT.open)).toEqual([...PLAIN_LINES, SEND_WITH_WARNINGS_TEXT.open]);
  });

  it('shows no box for a draft a person edited, with or without the part', () => {
    for (const parts of [null, { SEND_WITH_WARNINGS: ['email'] }] as Parts[]) {
      cleanup();
      const { store } = setup(parts);
      store.actions.update(s => { s.drafts[TID] = { ...s.drafts[TID]!, edited: true }; });
      render(<Live />);
      expect(button().disabled).toBe(false);
      expect(screen.queryByText(SEND_WITH_WARNINGS_TEXT.open)).toBeNull();
      expect(screen.queryByText(REVIEW_NOTE)).toBeNull();
      expect(screen.queryByText(PLAIN_LINES[0]!)).toBeNull();
    }
  });

  it('still blocks WhatsApp outside the 24-hour window with the part on', () => {
    const { store } = setup({ SEND_WITH_WARNINGS: ['whatsapp'] }, 'wa');
    store.actions.update(s => {
      const thread = s.threads[0];
      if (thread) thread.waWin = false;
    });
    render(<Live />);
    expect(button().disabled).toBe(true);
    expect(screen.getByRole('tooltip').textContent).toContain('24 timmar');
  });
});

describe('send with warnings in the phone view', () => {
  // The phone's button was never locked; with the part off the view shows no lines, as before.
  it('shows nothing with the part off, as before', () => {
    setup(null);
    render(<Live mobile />);
    expect(button(true).disabled).toBe(false);
    expect(screen.queryByText(REVIEW_NOTE)).toBeNull();
    expect(screen.queryByText(SEND_WITH_WARNINGS_TEXT.open)).toBeNull();
    expect(screen.queryByText(PLAIN_LINES[0]!)).toBeNull();
  });

  it('shows the lines and that the reply is not sent automatically with the part on for the channel', () => {
    setup({ SEND_WITH_WARNINGS: ['email'] });
    render(<Live mobile />);
    expect(button(true).disabled).toBe(false);
    expect(boxLines(SEND_WITH_WARNINGS_TEXT.open)).toEqual([...PLAIN_LINES, SEND_WITH_WARNINGS_TEXT.open]);
    expect(screen.queryByText(REVIEW_NOTE)).toBeNull();
    expect(screen.queryByText(/Åtagenderegel|Dokumentvalet/)).toBeNull();
  });

  it('needs the part of the thread\'s own channel ("wa" is WhatsApp)', () => {
    setup({ SEND_WITH_WARNINGS: ['email'] }, 'wa');
    render(<Live mobile />);
    expect(screen.queryByText(SEND_WITH_WARNINGS_TEXT.open)).toBeNull();
    cleanup();
    setup({ SEND_WITH_WARNINGS: ['whatsapp'] }, 'wa');
    render(<Live mobile />);
    expect(boxLines(SEND_WITH_WARNINGS_TEXT.open)).toEqual([...PLAIN_LINES, SEND_WITH_WARNINGS_TEXT.open]);
  });
});
