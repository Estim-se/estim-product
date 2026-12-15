// The send button sends with one tap (plan item 3): in the inbox's composer the button says "Skicka", on the computer
// and on the phone, with the same blocks as before. Only Hem in the mobile view asks first, with the app's
// confirmation; that is checked in hem.test.tsx.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { createRealStore } from '@/lib/real-store';

const fx = vi.hoisted(() => ({ store: null as ReturnType<typeof import('@/lib/real-store').createRealStore> | null }));
vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const store = fx.store;
    if (!store) throw new Error('Missing store');
    return { state: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: null, realStore: fx.store }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));
import { Composer } from '@/components/estim/composer';

// jsdom's window is 1024 wide (a computer); a test that makes it a phone width puts that back here.
afterEach(() => { cleanup(); window.innerWidth = 1024; fx.store = null; });

const TID = '33333333-3333-4333-8333-333333333333';
const DRAFT_TEXT = 'Hej Anna, det blir 6000 kr.';

function setup() {
  const store = createRealStore();
  store.connect(async () => ({ id: null }), async () => {});
  // Where the store hands a sent reply: one call per send.
  const delivery = vi.fn(async (_id: string) => ({ sent: true, error: null }));
  store.connectDelivery(delivery);
  store.hydrate({
    platform: false, role: 'ägare', company: { id: 'c1', name: 'Test AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650 }, profile: null,
    threads: [{ id: TID, company_id: 'c1', customer_id: 'k1', channel: 'email', status: 'svar', read: true, autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '', asks: [], facts: [], pending_sender: null, last_customer_wa_at: null, last_message_at: '2026-12-14T08:00:00Z', created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Lind', email: 'anna@example.se', phone: '070', address: '', place: '' }],
    messages: [],
    quotes: [],
    drafts: [{ thread_id: TID, company_id: 'c1', text: DRAFT_TEXT, variant: 'std', channel: 'email', attachments: [], edited: false, warnings: [], needs_review: false, document_ids: null, created_at: '2026-12-14T08:00:00Z', updated_at: '2026-12-14T08:00:00Z' }],
    moments: [], audit: [], channels: [], portalChoices: null, questionLists: null,
  } as never);
  fx.store = store;
  return { store, delivery };
}

function Live() {
  const state = useSyncExternalStore(fx.store!.subscribe, fx.store!.getSnapshot);
  const thread = state.threads[0];
  return thread ? <Composer thread={thread} /> : null;
}

const button = () => screen.getByRole('button', { name: 'Skicka' }) as HTMLButtonElement;
const tap = async () => { await act(async () => { fireEvent.click(button()); }); };

describe.each([['the computer', 1280], ['the phone', 390]] as const)('the send button in the inbox on %s', (_name, width) => {
  it('says "Skicka" and sends with one tap; nothing goes out before the tap', async () => {
    window.innerWidth = width;
    const { delivery } = setup();
    render(<Live />);
    expect(screen.queryByRole('button', { name: /Godkänn/ })).toBeNull();
    expect(button().textContent).toBe('Skicka');
    expect(button().disabled).toBe(false);
    expect(delivery).not.toHaveBeenCalled();
    await tap();
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(delivery).toHaveBeenCalledWith(TID);
    // The inbox never asks first; only Hem in the mobile view does.
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('what still blocks the one tap', () => {
  it('a draft that waits for review, until the text is edited (as before)', async () => {
    const { store, delivery } = setup();
    store.actions.update(s => { s.drafts[TID] = { ...s.drafts[TID]!, review: true, warn: ['Åtaganderegel: ange underlaget för varje tid, datum eller åtagande i commitments'] }; });
    render(<Live />);
    expect(button().disabled).toBe(true);
    expect(screen.getByRole('tooltip').textContent).toBe('Avstängd: ändra texten enligt varningen innan du skickar.');
    await tap();
    expect(delivery).not.toHaveBeenCalled();
  });

  it('an empty draft', async () => {
    const { store, delivery } = setup();
    store.actions.update(s => { s.drafts[TID] = { ...s.drafts[TID]!, text: '  ' }; });
    render(<Live />);
    expect(button().disabled).toBe(true);
    await tap();
    expect(delivery).not.toHaveBeenCalled();
  });
});
