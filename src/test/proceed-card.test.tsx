// PROCEED_CARD (plan item 15, parts email and whatsapp, off by default).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { initialThreads } from '@/data/inbox';
import { isProceedEvent, nextStepsOpen, proceedCardOn, visitDraftText, visitSlotText } from '@/lib/proceed-card';

const fx = vi.hoisted(() => ({
  parts: {} as Record<string, string[]>, drafts: {} as Record<string, unknown>,
  actions: { startDraft: vi.fn(), editDraft: vi.fn(), openDrawer: vi.fn(), setPriceForm: vi.fn() },
  store: { retryAi: vi.fn(), questionReply: vi.fn() },
  conv: null as unknown,
}));
// CASES: the conversation the card's case belongs to (null: CASES off, today's card).
vi.mock('@/components/estim/case-conversation', async orig => ({ ...(await orig<typeof import('@/components/estim/case-conversation')>()), useCaseConversation: () => fx.conv }));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ mode: 'real', realStore: fx.store, data: { company: { name: 'Volt El' }, features: { on: [], parts: fx.parts, testCompany: true, testCompanies: true } } }),
}));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: fx.drafts }, actions: fx.actions }) }));
vi.mock('@/components/estim/sent-quote-box', () => ({ SentQuoteBox: () => null }));
import { Message } from '@/components/estim/message';

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.parts = {}; fx.drafts = {}; fx.conv = null; });

const event = { from: 'sys', text: 'Anna Svensson vill gå vidare med prisuppskattning #1004', time: '10:00' };
const base = () => { const t = initialThreads()[0]; if (!t) throw new Error('fixture'); return { ...t, ch: 'email', name: 'Anna Svensson' }; };

describe('rules', () => {
  it('recognises the event and offers the next steps only on the latest one, until the company has written', () => {
    expect(isProceedEvent(event)).toBe(true);
    expect(isProceedEvent({ from: 'kund', text: event.text })).toBe(false);
    expect(isProceedEvent({ from: 'sys', text: 'Offert #1004 skickad' })).toBe(false);
    const kund = { from: 'kund', text: 'Hej' };
    expect(nextStepsOpen([kund, event], event)).toBe(true);
    expect(nextStepsOpen([event, kund], event)).toBe(true);
    expect(nextStepsOpen([event, { from: 'vv', text: 'Vi kommer tisdag' }], event)).toBe(false);
    const later = { ...event };
    expect(nextStepsOpen([event, later], event)).toBe(false);
  });

  it('writes the proposed times into a draft text and nothing without a valid time', () => {
    expect(visitSlotText('2026-12-17T09:00')).toBe('torsdag 17 december kl. 09:00');
    expect(visitSlotText('2026-02-31T09:00')).toBeNull();
    expect(visitDraftText('Anna', ['', 'x'], 'Volt El')).toBeNull();
    const one = visitDraftText('Anna', ['2026-12-17T09:00'], 'Volt El');
    expect(one).toContain('Hej Anna!');
    expect(one).toContain('Passar det torsdag 17 december kl. 09:00?');
    expect(visitDraftText('', ['2026-12-17T09:00', '2026-12-18T13:30', '2026-12-17T09:00'], '')).toContain('- fredag 18 december kl. 13:30');
  });

  it('is per channel', () => {
    const ws = { data: { features: { on: [], parts: { PROCEED_CARD: ['email'] }, testCompany: true, testCompanies: true } } };
    expect(proceedCardOn(ws, 'email')).toBe(true);
    expect(proceedCardOn(ws, 'wa')).toBe(false);
  });
});

describe('the card', () => {
  it('is today\'s small row while the flag is off', () => {
    const t = { ...base(), msgs: [event] };
    const { container } = render(<Message message={event as never} thread={t as never} />);
    expect(container.querySelector('.sys')).toBeTruthy();
    expect(screen.queryByText('Förslag på nästa steg:')).toBeNull();
  });

  it('offers the steps inside the card; Platsbesök shows as chosen and picks times like the Platsbesök box', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    const t = { ...base(), msgs: [event] };
    const { container } = render(<Message message={event as never} thread={t as never} />);
    expect(container.querySelector('.proceed-card .proceed-next')).toBeTruthy();
    expect(screen.getByText('Förslag på nästa steg:')).toBeTruthy();
    const visit = screen.getByRole('button', { name: 'Platsbesök' });
    expect(visit.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(visit);
    expect(visit.getAttribute('aria-expanded')).toBe('true');
    expect(visit.classList.contains('is-open')).toBe(true);
    // The shared time list: a calendar button and 24-hour selects, never the browser's own date-time field.
    expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Datum 1' })).toBeTruthy();
    expect((screen.getByLabelText('Timme 1') as HTMLSelectElement).options).toHaveLength(25);
    const submit = screen.getByRole('button', { name: 'Lägg tiderna i ett svarsutkast' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(fx.actions.startDraft).not.toHaveBeenCalled();
    if (t.q) {
      fireEvent.click(screen.getByRole('button', { name: 'Slutgiltig offert' }));
      expect(fx.actions.openDrawer).toHaveBeenCalledWith(t.id);
      expect(fx.actions.setPriceForm).toHaveBeenCalledWith('fast');
    }
  });

  it('IP-H (IR 16): the proceed counts as the customer writing last; without an AI path Följdfrågor opens an empty reply', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    // The company wrote last (the sent quote), then the customer pressed "Gå vidare": the AI has nothing to answer yet,
    // so the person gets an empty reply of their own (TODO IP-F9: an AI draft that reads the portal message).
    const sent = { ...base(), q: null, msgs: [{ from: 'kund', text: 'Hej', time: '09:00' }, { from: 'vv', text: 'Offert', time: '09:30' }, event] };
    render(<Message message={event as never} thread={sent as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Följdfrågor' }));
    expect(fx.actions.startDraft).toHaveBeenCalledWith(sent.id, 'email', '');
    expect(fx.store.retryAi).not.toHaveBeenCalled();
    cleanup();
    const asked = { ...base(), q: null, msgs: [event, { from: 'kund', text: 'En fråga till', time: '10:30' }] };
    render(<Message message={event as never} thread={asked as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Följdfrågor' }));
    expect(fx.store.retryAi).toHaveBeenCalledWith(asked.id);
  });

  it('shows no steps once the company has replied', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    const t = { ...base(), msgs: [event, { from: 'vv', text: 'Vi hörs', time: '11:00' }] };
    render(<Message message={event as never} thread={t as never} />);
    expect(screen.queryByText('Förslag på nästa steg:')).toBeNull();
  });
});

// IP-H (IR 16 and the Hem card, flag IP_PROCEED_HEM).
import { hemProceed, parseProceed, proceedHemOn } from '@/lib/proceed-card';

describe('IP-H: the proceed event read in parts', () => {
  it('splits name, number and the customer\'s message at the first " — " after the number', () => {
    expect(parseProceed('Anna Svensson vill gå vidare med prisuppskattning #1004')).toEqual({ name: 'Anna Svensson', nr: '1004', message: null });
    expect(parseProceed('Anna vill gå vidare med prisuppskattning #1004 — Kan ni komma i vecka 3 — gärna tisdag?')).toEqual({ name: 'Anna', nr: '1004', message: 'Kan ni komma i vecka 3 — gärna tisdag?' });
    expect(parseProceed('Offert #1004 skickad')).toBeNull();
  });

  it('the card shows the heading in bold and the message under "Meddelande:"', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    const withMsg = { ...event, text: `${event.text} — Kan ni komma i vecka 3?` };
    const { container } = render(<Message message={withMsg as never} thread={{ ...base(), msgs: [withMsg] } as never} />);
    expect(container.querySelector('.proceed-text b')?.textContent).toBe('Anna Svensson vill gå vidare med prisuppskattning #1004');
    expect(container.querySelector('.proceed-message')?.textContent).toBe('Meddelande: Kan ni komma i vecka 3?');
  });

  it('a text of another shape is shown as it is', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    const odd = { from: 'sys', text: 'Anna  vill gå vidare med prisuppskattning #1004', time: '10:00' };
    const { container } = render(<Message message={odd as never} thread={{ ...base(), msgs: [odd] } as never} />);
    expect(container.querySelector('.proceed-message')).toBeNull();
  });
});

describe('IP-H: the Hem card "Kunden vill gå vidare"', () => {
  // 'hem' stands for the flag IP_PROCEED_HEM; the other words are PROCEED_CARD's parts.
  const ws = (parts: string[]) => ({ data: { features: { on: parts.includes('hem') ? ['IP_PROCEED_HEM'] : [], parts: { PROCEED_CARD: parts.filter(p => p !== 'hem') }, testCompany: true, testCompanies: true } } });
  const ev = { from: 'sys', text: 'Anna vill gå vidare med prisuppskattning #1004 — Gärna tisdag', sentAt: '2026-12-14T10:00:00Z' };

  it('needs IP_PROCEED_HEM and PROCEED_CARD\'s part for the thread\'s channel; PROCEED_CARD alone (even live) does not show it', () => {
    expect(proceedHemOn(ws(['email', 'hem']), 'email')).toBe(true);
    expect(proceedHemOn(ws(['email']), 'email')).toBe(false);
    expect(proceedHemOn(ws(['hem']), 'email')).toBe(false);
    expect(proceedHemOn(ws(['email', 'hem']), 'wa')).toBe(false);
  });

  it('names the portal name, and the card name only when it differs', () => {
    expect(hemProceed({ name: 'Anna', status: 'skickad', msgs: [ev] })).toEqual({ name: 'Anna', nr: '1004', message: 'Gärna tisdag', cardName: null, at: ev.sentAt });
    expect(hemProceed({ name: 'Anna Lind', status: 'skickad', msgs: [ev] })?.cardName).toBe('Anna Lind');
  });

  it('stays after a plain reply and leaves once a new version is sent, the case is completed or won', () => {
    expect(hemProceed({ name: 'Anna', status: 'skickad', msgs: [ev, { from: 'vv', text: 'Vi återkommer' }] })).not.toBeNull();
    expect(hemProceed({ name: 'Anna', status: 'skickad', msgs: [ev, { from: 'vv', text: 'Ny version', quote: true }] })).toBeNull();
    expect(hemProceed({ name: 'Anna', status: 'skickad', msgs: [ev], case: { completedAt: '2026-12-15T10:00:00Z' } })).toBeNull();
    expect(hemProceed({ name: 'Anna', status: 'vunnen', msgs: [ev] })).toBeNull();
    expect(hemProceed({ name: 'Anna', status: 'skickad', msgs: [{ from: 'kund', text: 'Hej' }] })).toBeNull();
  });
});

describe('IP-H (review of #411)', () => {
  const ev = { from: 'sys', text: 'Anna vill gå vidare med prisuppskattning #1004', sentAt: '2026-12-14T10:00:00Z' };

  it('stays after a booked visit and other statuses; only a sent quote, completion or a win remove it', () => {
    expect(hemProceed({ name: 'Anna', status: 'bokat', msgs: [ev] })).not.toBeNull();
    expect(hemProceed({ name: 'Anna', status: 'oppnad', msgs: [ev, { from: 'sys', text: 'Offert #1004 öppnad' }] })).not.toBeNull();
  });

  it('LAZY_INBOX: only loaded messages count, so a later system row that replaced the event hides the card', () => {
    // The lazy workspace keeps the latest visible system row; the proceed event is then not among the loaded rows.
    expect(hemProceed({ name: 'Anna', status: 'skickad', msgs: [{ from: 'vv', text: 'Offert', quote: true }, { from: 'sys', text: 'Offert #1004 öppnad' }] })).toBeNull();
    expect(hemProceed({ name: 'Anna', status: 'skickad', msgs: [{ from: 'vv', text: 'Offert', quote: true }, ev] })).not.toBeNull();
  });

  it('CASES, two cases: a step waits with "Svarsrutan gäller …" when the reply box belongs to the other case', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    const t = { ...base(), id: 'case-a', q: null, msgs: [{ from: 'kund', text: 'Hej', time: '09:00' }, { from: 'vv', text: 'Offert', time: '09:30' }, event] };
    const other = { ...base(), id: 'case-b', job: 'Solceller' };
    fx.conv = { id: 'case-a', cases: [t, other], messages: [], drafting: other };
    render(<Message message={event as never} thread={t as never} />);
    const ask = screen.getByRole('button', { name: 'Följdfrågor' }) as HTMLButtonElement;
    expect(ask.disabled).toBe(true);
    const why = screen.getByText(/^Svarsrutan gäller /);
    expect(ask.getAttribute('aria-describedby')).toBe(why.id);
    fireEvent.click(ask);
    expect(fx.actions.startDraft).not.toHaveBeenCalled();
  });

  it('CASES, the proceeded case drafts: Följdfrågor opens its reply as without cases', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    const t = { ...base(), id: 'case-a', q: null, msgs: [{ from: 'kund', text: 'Hej', time: '09:00' }, { from: 'vv', text: 'Offert', time: '09:30' }, event] };
    fx.conv = { id: 'case-a', cases: [t, { ...base(), id: 'case-b' }], messages: [], drafting: t };
    render(<Message message={event as never} thread={t as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Följdfrågor' }));
    expect(fx.actions.startDraft).toHaveBeenCalledWith('case-a', 'email', '');
  });
});

describe('IP-H (second review of #411)', () => {
  it('readOnly: the card shows no next steps', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    render(<Message message={event as never} thread={{ ...base(), msgs: [event] } as never} readOnly />);
    expect(screen.queryByText('Förslag på nästa steg:')).toBeNull();
  });

  it('a person\'s own text is never rewritten from Följdfrågor: it only focuses the reply', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    fx.drafts = { [base().id]: { text: 'Hej Anna, jag ringer dig i morgon.', edited: true } };
    const asked = { ...base(), q: null, msgs: [event, { from: 'kund', text: 'En fråga till', time: '10:30' }] };
    render(<Message message={event as never} thread={asked as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Följdfrågor' }));
    expect(fx.store.retryAi).not.toHaveBeenCalled();
    expect(fx.store.questionReply).not.toHaveBeenCalled();
    expect(fx.actions.startDraft).not.toHaveBeenCalled();
  });
});
