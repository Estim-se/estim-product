// PROCEED_CARD (plan item 15, parts email and whatsapp, off by default).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { initialThreads } from '@/data/inbox';
import { isProceedEvent, nextStepsOpen, proceedCardOn, visitDraftText, visitSlotText } from '@/lib/proceed-card';

const fx = vi.hoisted(() => ({
  parts: {} as Record<string, string[]>, drafts: {} as Record<string, unknown>,
  actions: { startDraft: vi.fn(), editDraft: vi.fn(), openDrawer: vi.fn(), setPriceForm: vi.fn() },
  store: { retryAi: vi.fn(), questionReply: vi.fn() },
}));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ mode: 'real', realStore: fx.store, data: { company: { name: 'Volt El' }, features: { on: [], parts: fx.parts, testCompany: true, testCompanies: true } } }),
}));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: fx.drafts }, actions: fx.actions }) }));
vi.mock('@/components/estim/sent-quote-box', () => ({ SentQuoteBox: () => null }));
import { Message } from '@/components/estim/message';

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.parts = {}; fx.drafts = {}; });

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

  it('offers Följdfrågor only when the AI can write: the customer wrote last', () => {
    fx.parts = { PROCEED_CARD: ['email'] };
    // The company wrote last (the sent quote), then the customer pressed "Gå vidare": nothing for the AI to answer.
    const sent = { ...base(), q: null, msgs: [{ from: 'kund', text: 'Hej', time: '09:00' }, { from: 'vv', text: 'Offert', time: '09:30' }, event] };
    render(<Message message={event as never} thread={sent as never} />);
    expect(screen.queryByRole('button', { name: 'Följdfrågor' })).toBeNull();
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
