import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Thread } from '@/data/inbox';
import type { Draft } from '@/lib/estim-store';
import { canSendDraft } from '@/lib/can-send-draft';
import { daysSinceQuoteSent, isRowTap, pendingDraftThreads, quoteDraftThreads, sentAgoText, unreadThreads, waitingForPerson } from '@/lib/hem';
import { waitingThreads } from '@/data/inbox';

// `features` is the workspace's flag view (send-with-warnings.test.tsx in this file); absent everywhere else.
const fx = vi.hoisted(() => ({ mode: 'real' as 'real' | 'demo', send: vi.fn(), select: vi.fn(), navigate: vi.fn(), editDraft: vi.fn(), delAtt: vi.fn(), openDrawer: vi.fn(), state: { threads: [] as unknown[], drafts: {} as Record<string, unknown> }, ws: { drafts: [] as unknown[], documentLibrary: [] as unknown[] } as { drafts: unknown[]; documentLibrary: unknown[]; features?: unknown } }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fx.navigate,
  Link: ({ to, children, className }: React.PropsWithChildren<{ to: string; className?: string }>) => <a href={to} className={className}>{children}</a>,
}));
vi.mock(import('@tanstack/react-start'), async (importOriginal) => ({ ...(await importOriginal()), useServerFn: ((fn: unknown) => fn) as never }));
// No query provider here, so the draft's own-attachments row (draft-attachments.tsx) renders nothing.
vi.mock('@tanstack/react-query', async () => ({ useQuery: () => ({ data: [] }), QueryClientContext: (await import('react')).createContext(undefined) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: fx.state, actions: { send: fx.send, select: fx.select, editDraft: fx.editDraft, delAtt: fx.delAtt, openDrawer: fx.openDrawer } }) }));
// Hem exists only in the new look; its embedded composer must render that look whatever VITE_NEW_UI the run has.
vi.mock('@/lib/new-ui', async orig => ({ ...(await orig<typeof import('@/lib/new-ui')>()), useNewUi: () => true }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: fx.mode, data: { company: { id: 'c1' }, profile: { display_name: 'Kim Egenvall' }, messages: [], drafts: fx.ws.drafts, documentLibrary: fx.ws.documentLibrary, features: fx.ws.features } }) }));

import { HemPage } from '@/components/estim/v2/hem-page';
const REMOVED_SEND_NOTE = 'Det här svaret skickas inte automatiskt. Skicka det själv när du har kontrollerat punkterna ovan.';

const thread = (o: Partial<Thread> = {}): Thread => ({
  id: 't1', name: 'Anna Berg', ini: 'AB', ch: 'email', chs: ['email'], time: '16:08', place: '', addr: '', phone: '', email: 'a@b.se',
  job: 'Ny elcentral', status: 'svar', read: true, autopilot: false, waWin: true, msgs: [], asks: [], facts: [], why: '', att: [], events: [], q: null, ...o,
});
const draft = (o: Partial<Draft> = {}): Draft => ({ text: 'Hej!', v: 'std', ch: 'email', att: [], edited: false, ...o });
const show = (t: Thread, d: Draft) => { fx.state = { threads: [t], drafts: { [t.id]: d } }; return render(<HemPage />); };

// jsdom's window is 1024 wide (a computer); a test that makes it a phone width puts that back here.
afterEach(() => { cleanup(); vi.clearAllMocks(); fx.mode = 'real'; window.innerWidth = 1024; fx.ws = { drafts: [], documentLibrary: [], features: undefined }; });

describe('Hem: Svarsutkast', () => {
  it('sends nothing without a click, and exactly once per click on Skicka (one tap on the computer, no dialog)', () => {
    show(thread(), draft());
    expect(fx.send).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Godkänn till Anna Berg/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skicka till Anna Berg' }));
    expect(fx.send).toHaveBeenCalledTimes(1);
    expect(fx.send).toHaveBeenCalledWith('t1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Plan item 3, the user's decision of 2026-12-15: on Hem in the mobile view "Skicka" first asks; the two-tap button
  // is gone everywhere.
  it('asks first on Hem in the mobile view: the confirmation names the customer, and only its Skicka sends', () => {
    window.innerWidth = 390;
    show(thread(), draft());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skicka till Anna Berg' }));
    expect(fx.send).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog', { name: 'Skicka svaret till Anna Berg?' });
    expect(dialog.textContent).toContain('Vill du läsa igenom svaret först? Välj Avbryt och tryck på Granska.');
    // Avbryt closes it and sends nothing.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fx.send).not.toHaveBeenCalled();
    // Again: the confirmation's Skicka sends once.
    fireEvent.click(screen.getByRole('button', { name: 'Skicka till Anna Berg' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Skicka' }));
    expect(fx.send).toHaveBeenCalledExactlyOnceWith('t1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each([false, true])('demo mobile sends only after confirmation (expanded=%s)', expanded => {
    fx.mode = 'demo';
    window.innerWidth = 390;
    show(thread(), draft());
    if (expanded) fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    const label = expanded ? 'Skicka till Anna Berg (granskat)' : 'Skicka till Anna Berg';
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(fx.send).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Avbryt' }));
    expect(fx.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: label }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Skicka' }));
    expect(fx.send).toHaveBeenCalledExactlyOnceWith('t1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks only on a phone: from the mobile breakpoint and above, Hem sends with one tap', () => {
    window.innerWidth = 768;
    show(thread(), draft());
    expect(screen.queryByRole('button', { name: /Godkänn till Anna Berg/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skicka till Anna Berg' }));
    expect(fx.send).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('still asks in the mobile view from the expanded review, whose Skicka (granskat) sends once confirmed', () => {
    window.innerWidth = 390;
    show(thread(), draft());
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skicka till Anna Berg (granskat)' }));
    expect(fx.send).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Skicka' }));
    expect(fx.send).toHaveBeenCalledExactlyOnceWith('t1');
  });

  it('Granska expands the draft; only "Inkorgen" opens Inkorg, nothing is sent', () => {
    show(thread(), draft());
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    expect(fx.navigate).not.toHaveBeenCalled();
    expect(fx.select).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Inkorgen$/ }));
    expect(fx.select).toHaveBeenCalledWith('t1');
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/inkorg' });
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('edits on Hem through the shared draft action without navigating or sending, preserving attachments', () => {
    const d = draft({ text: 'Utkast att redigera', att: ['Offert #1007'] });
    const page = show(thread(), d);
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    fireEvent.click(screen.getByRole('button', { name: 'Redigera svarsutkast till Anna Berg' }));
    const editor = screen.getByRole('textbox', { name: 'AI-förslag till svar' });
    expect(document.activeElement).toBe(editor);
    expect((editor as HTMLTextAreaElement).value).toBe(d.text);
    fireEvent.change(editor, { target: { value: 'Mitt ändrade svar' } });
    expect(fx.editDraft).toHaveBeenCalledExactlyOnceWith('t1', 'Mitt ändrade svar');
    expect(fx.select).not.toHaveBeenCalled();
    expect(fx.navigate).not.toHaveBeenCalled();
    expect(fx.send).not.toHaveBeenCalled();
    expect(fx.state.drafts['t1']).toEqual(d);
    fx.state.drafts['t1'] = { ...d, text: 'Mitt ändrade svar', edited: true };
    page.rerender(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Avsluta redigering till Anna Berg' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Mitt ändrade svar')).toBeTruthy();
    expect(screen.getByText('Offert #1007')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ta bort Offert #1007' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skicka till Anna Berg (granskat)' }));
    expect(fx.send).toHaveBeenCalledExactlyOnceWith('t1');
  });

  it('does not allow editing while a draft is being sent', () => {
    show(thread(), draft({ busy: true, sending: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    const edit = screen.getByRole('button', { name: 'Redigera svarsutkast till Anna Berg' });
    expect((edit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(edit);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(fx.editDraft).not.toHaveBeenCalled();
    expect(fx.send).not.toHaveBeenCalled();
  });

  const blocked: [string, Partial<Thread>, Partial<Draft>][] = [
    ['busy', {}, { busy: true }],
    ['pending email sender', { pendingSender: { name: null, email: 'x@y.se', phone: null, source: 'form' } }, {}],
    ['review without an edit', {}, { review: true, warn: ['Pris saknas'] }],
    ['empty text', {}, { text: '  ' }],
    ['SMS', {}, { ch: 'sms' }],
  ];
  it.each(blocked)('disables Skicka when %s, like the Composer', (_, t, d) => {
    expect(canSendDraft(thread(t), draft(d), true).ok).toBe(false);
    show(thread(t), draft(d));
    const btn = screen.getByRole('button', { name: 'Skicka till Anna Berg' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('allows a reviewed draft once edited, and blocks WhatsApp outside 24 h while email stays allowed', () => {
    expect(canSendDraft(thread(), draft({ review: true, edited: true }), true).ok).toBe(true);
    const wa = canSendDraft(thread({ waWin: false }), draft({ ch: 'wa' }), true);
    expect(wa.ok).toBe(false);
    expect(canSendDraft(thread({ waWin: false }), draft({ ch: 'email' }), true).ok).toBe(true);
    expect(wa.note).toContain('Utanför 24 h');
    expect(wa.reason).toContain('24 timmar');
  });

  // SEND_WITH_WARNINGS: with the part on for the thread's channel a person may send a draft that waits for review.
  const waiting = draft({ review: true, warn: ['Åtaganderegel: ange underlaget för varje tid, datum eller åtagande i commitments', 'Dokumentvalet är inte tillåtet'] });
  const withFeatures = (parts: Record<string, string[]>) => { fx.ws = { drafts: [], documentLibrary: [], features: { on: [], parts, testCompany: false, testCompanies: true } }; };
  // The row's button; the expanded review has a second one with the same name.
  const sendButton = () => screen.getAllByRole('button', { name: /^Skicka till Anna Berg/ })[0] as HTMLButtonElement;
  // The lines to check sit behind the "Kontrollera" button of the draft's tool row.
  const expand = () => { fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' })); const k = screen.getByRole('button', { name: /^Kontrollera/ }); if (k.getAttribute('aria-expanded') !== 'true') fireEvent.click(k); };
  const warnLines = () => Array.from(document.querySelectorAll('.draft-tool-warnings li')).map(li => li.textContent);

  it('frees Skicka when SEND_WITH_WARNINGS is on for the channel: the lines to check, without extra send instructions', () => {
    withFeatures({ SEND_WITH_WARNINGS: ['email'] });
    show(thread(), waiting);
    expect(sendButton().disabled).toBe(false);
    expand();
    expect(warnLines()).toEqual([
      'Se över tider och dagar i utkastet. Kontrollera även andra löften mot konversationen, så att inget felaktigt utlovas.',
      'Ett dokument som AI:n valde kunde inte bifogas.',
    ]);
    expect(screen.queryByText(/Se över utkastet/)).toBeNull();
    // One tap sends the draft as it is.
    fireEvent.click(sendButton());
    expect(fx.send).toHaveBeenCalledExactlyOnceWith('t1');
  });

  it('keeps Skicka locked when the part is off, also for a WhatsApp thread with only the email part', () => {
    withFeatures({ QUESTION_LIST: ['email'] });
    show(thread(), waiting);
    expect(sendButton().disabled).toBe(true);
    expand();
    expect(warnLines()).toEqual([
      'Se över tider och dagar i utkastet. Kontrollera även andra löften mot konversationen, så att inget felaktigt utlovas.',
      'Ett dokument som AI:n valde kunde inte bifogas.',
    ]);
    expect(screen.queryByText(REMOVED_SEND_NOTE)).toBeNull();
    cleanup();
    withFeatures({ SEND_WITH_WARNINGS: ['email'] });
    show(thread({ ch: 'wa', chs: ['wa'] }), { ...waiting, ch: 'wa' });
    expect(sendButton().disabled).toBe(true);
    expand();
    expect(screen.queryByText(REMOVED_SEND_NOTE)).toBeNull();
    cleanup();
    withFeatures({ SEND_WITH_WARNINGS: ['whatsapp'] });
    show(thread({ ch: 'wa', chs: ['wa'] }), { ...waiting, ch: 'wa' });
    expect(sendButton().disabled).toBe(false);
    expand();
    expect(warnLines()).toHaveLength(2);
  });

  it('shows no line about automatic sending for a draft a person edited', () => {
    withFeatures({ SEND_WITH_WARNINGS: ['email'] });
    show(thread(), { ...waiting, edited: true });
    expect(sendButton().disabled).toBe(false);
    expand();
    expect(warnLines()).toHaveLength(2);
    expect(screen.queryByText(REMOVED_SEND_NOTE)).toBeNull();
  });

  it('explains why sending is off, and gives no reason when it is allowed', () => {
    expect(canSendDraft(thread(), draft({ text: ' ' }), true).reason).toContain('skriv ett meddelande');
    expect(canSendDraft(thread(), draft({ ch: 'sms' }), true).reason).toContain('SMS');
    expect(canSendDraft(thread(), draft({}), true).reason).toBeUndefined();
  });

  it('shows Skickar… while sending and the delivery error', () => {
    show(thread({ deliveryError: 'WhatsApp-svaret kunde inte skickas.' }), draft({ busy: true, sending: true }));
    expect(screen.getByRole('button', { name: 'Skicka till Anna Berg' }).textContent).toBe('Skickar…');
    expect(screen.getByRole('alert').textContent).toContain('kunde inte skickas');
  });

  it('shows an attached quote as a read-only card in review mode: it opens the quote but cannot be removed', () => {
    const q = { nr: '1004', owners: 1, addOn: false, prisform: 'fast' as const, lines: [{ t: 'Uttag', typ: 'material' as const, q: 1, u: 'st', p: 1500, rot: false }] };
    show(thread({ q }), draft({ att: ['Offert #1004'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    expect(screen.getByText('Bifogas med svaret')).toBeTruthy();
    expect(screen.getByText('inkl. moms')).toBeTruthy();
    expect(screen.getByText(/Skickas via e-post med Offert #1004/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Offert #1004.*Bifogas med svaret/ }));
    expect(fx.openDrawer).toHaveBeenCalledExactlyOnceWith('t1');
    expect(screen.queryByRole('button', { name: 'Ta bort Offert #1004' })).toBeNull();
    expect(fx.delAtt).not.toHaveBeenCalled();
  });

  it('offers Redigera in words and as a pencil beside Mottaget/Svarsutkast; editing keeps only Klar and Skicka', () => {
    const q = { nr: '1004', owners: 1, addOn: false, prisform: 'fast' as const, lines: [{ t: 'Uttag', typ: 'material' as const, q: 1, u: 'st', p: 1500, rot: false }] };
    show(thread({ q, msgs: [{ from: 'kund', text: 'Hej, kan ni komma?', time: '10:00' }] }), draft({ att: ['Offert #1004'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    const edit = screen.getByRole('button', { name: 'Redigera svarsutkast till Anna Berg' });
    expect(edit.textContent).toBe('Redigera');
    expect(edit.querySelector('svg')).toBeNull();
    expect(edit.closest('article')!.className).toContain('is-open');
    const pencil = screen.getByRole('button', { name: 'Redigera svaret till Anna Berg' });
    expect(pencil.closest('.v2-hem-review-tabrow')?.querySelector('.v2-hem-review-tabs')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Visa mottaget' }));
    fireEvent.click(pencil);
    expect(screen.getByRole('textbox', { name: 'AI-förslag till svar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Redigera svaret till Anna Berg' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Inkorgen$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Offertutkast/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Skicka$/ })).toBeNull();
    const done = screen.getByRole('button', { name: 'Avsluta redigering till Anna Berg' });
    expect(done.textContent).toBe('Klar');
    // Only Klar remains, inside the edit box in the button row with the channel choice; Skicka returns after Klar.
    expect(done.closest('.composer')).not.toBeNull();
    expect(done.closest('.cmp-f')!.contains(screen.getByRole('button', { name: 'Bifoga' }))).toBe(true);
    expect(done.closest('.cmp-embedded-end')!.contains(screen.getByRole('group', { name: 'Skicka via' }))).toBe(true);
    expect(screen.getAllByRole('group', { name: 'Skicka via' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Skicka till Anna Berg (granskat)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Avsluta redigering till Anna Berg' }));
    expect(screen.getByRole('button', { name: /^Inkorgen$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Skicka till Anna Berg (granskat)' })).toBeTruthy();
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('a tap on the row opens and closes the review; a swipe, the row buttons and the open review do not toggle it', () => {
    show(thread(), draft({ text: 'Utkast för raden' }));
    const title = screen.getByRole('heading', { name: 'Svara Anna Berg' });
    // jsdom's pointer events carry no coordinates; a mouse event of the same type does.
    const press = (x: number, y: number) => title.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
    // A swipe or scroll: the press moved before release.
    press(10, 10);
    fireEvent.click(title, { clientX: 10, clientY: 60 });
    expect(screen.queryByText('Meddelande som skickas')).toBeNull();
    // A tap opens the review.
    press(10, 10);
    fireEvent.click(title, { clientX: 12, clientY: 11 });
    expect(screen.getByText('Meddelande som skickas')).toBeTruthy();
    // Presses inside the open review stay there.
    fireEvent.click(screen.getByText('Utkast för raden'));
    expect(screen.getByText('Meddelande som skickas')).toBeTruthy();
    // Skicka on the row sends without toggling the review.
    fireEvent.click(screen.getByRole('button', { name: 'Skicka till Anna Berg' }));
    expect(screen.getByText('Meddelande som skickas')).toBeTruthy();
    expect(fx.send).toHaveBeenCalledTimes(1);
    // A second tap on the row closes it.
    fireEvent.click(title);
    expect(screen.queryByText('Meddelande som skickas')).toBeNull();
  });

  it('counts a press as a tap only when it barely moved and no text is selected', () => {
    expect(isRowTap({ x: 0, y: 0 }, { x: 6, y: 6 })).toBe(true);
    expect(isRowTap({ x: 0, y: 0 }, { x: 0, y: 30 })).toBe(false);
    expect(isRowTap(null, { x: 100, y: 100 })).toBe(true);
    expect(isRowTap({ x: Number.NaN, y: 0 }, { x: 0, y: 0 })).toBe(true);
    expect(isRowTap({ x: 0, y: 0 }, { x: 0, y: 0 }, 'Anna')).toBe(false);
  });

  it('shows AI working status in Granska mode while regenerating a draft and disables edit', () => {
    const q = { nr: '1004', owners: 1, addOn: false, prisform: 'fast' as const, lines: [{ t: 'Uttag', typ: 'material' as const, q: 1, u: 'st', p: 1500, rot: false }] };
    show(thread({ q }), draft({ text: 'Gammalt utkast', att: ['Offert #1004'], busy: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    expect(screen.getByRole('status').textContent).toContain('AI uppdaterar svarsutkastet…');
    expect((screen.getByRole('button', { name: 'Redigera svarsutkast till Anna Berg' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the empty state when nothing waits', () => {
    fx.state = { threads: [thread({ status: 'ai' })], drafts: {} };
    render(<HemPage />);
    expect(screen.getByText('Allt är besvarat. Nya förfrågningar hamnar här.')).toBeTruthy();
  });
});

describe('Hem: Offerter ute', () => {
  it('counts whole days since the latest delivered quote message', () => {
    const now = Date.parse('2026-12-08T12:00:00Z');
    const rows = [
      { thread_id: 't1', from: 'user', sent_at: '2026-11-20T10:00:00Z', attachments: ['Offert #1007'], delivery_status: 'sent' },
      { thread_id: 't1', from: 'user', sent_at: '2026-12-01T10:00:00Z', attachments: ['Offert #1007'], delivery_status: 'sent' },
      { thread_id: 't1', from: 'user', sent_at: '2026-12-07T10:00:00Z', attachments: ['Offert #1007'], delivery_status: 'not_sent' },
      { thread_id: 't1', from: 'customer', sent_at: '2026-12-08T10:00:00Z', attachments: ['Offert.pdf'], delivery_status: 'sent' },
    ];
    expect(daysSinceQuoteSent('t1', rows, now)).toBe(7);
    expect(daysSinceQuoteSent('t2', rows, now)).toBeNull();
    expect(sentAgoText(7)).toBe('Skickad för 7 dagar sedan');
  });
});

describe('Hem: Offertutkast att granska', () => {
  const q = { nr: '1', owners: 1, addOn: false, prisform: 'fast' as const, lines: [] };
  it('lists all unsent quotes, including those attached to pending replies', () => {
    const attached = thread({ id: 'attached', q });
    const reply = draft({ att: ['Offert #1'] });
    fx.state = { threads: [attached], drafts: { attached: reply } };
    expect(quoteDraftThreads(fx.state.threads as Thread[]).map(t => t.id)).toEqual(['attached']);
    render(<HemPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Granska offertutkast till Anna Berg' }));
    expect(fx.openDrawer).toHaveBeenCalledExactlyOnceWith('attached');
    expect(fx.send).not.toHaveBeenCalled();
    expect(fx.select).not.toHaveBeenCalled();
    expect(fx.navigate).not.toHaveBeenCalled();
  });
  it('excludes sent and won quotes and conversations without quotes', () => {
    const threads = [
      thread({ id: 'draft', q }),
      thread({ id: 'sent', q, msgs: [{ id: 'm1', from: 'vi', time: '12:00', text: 'Offert', quote: true }] }),
      thread({ id: 'won', status: 'vunnen', q }),
      thread({ id: 'noquote' }),
    ];
    expect(quoteDraftThreads(threads).map(t => t.id)).toEqual(['draft']);
  });
});

describe('Hem: brådskande WhatsApp först', () => {
  it('puts open-window WhatsApp drafts first, least time left first', async () => {
    const { pendingDraftThreads } = await import('@/lib/hem');
    const { waHoursLeft } = await import('@/lib/channel-rules');
    const now = Date.parse('2026-12-03T12:00:00Z');
    const h = (n: number) => new Date(now - n * 3600000).toISOString();
    const t = (id: string, waLast: string | null) => ({ id, status: 'svar', read: true, autopilot: false, msgs: [], waLast }) as never;
    const threads = [t('mail', null), t('wa20', h(20)), t('wa2', h(2)), t('waOld', h(30))];
    const drafts = { mail: { ch: 'email', att: [] }, wa20: { ch: 'wa', att: [] }, wa2: { ch: 'wa', att: [] }, waOld: { ch: 'wa', att: [] } } as never;
    expect(pendingDraftThreads(threads, drafts, now).map((x: { id: string }) => x.id)).toEqual(['wa20', 'wa2', 'mail', 'waOld']);
    expect(waHoursLeft(h(20), now)).toBe(4);
    expect(waHoursLeft(h(30), now)).toBeNull();
  });
});

describe('Hem: library documents on an email draft', () => {
  it('shows the documents the AI chose, so the person approving sees what is attached', () => {
    fx.ws = { drafts: [{ thread_id: 't1', document_ids: ['d1'] }], documentLibrary: [{ id: 'd1', name: 'Ansvarsförsäkring' }] };
    show(thread(), draft());
    fireEvent.click(screen.getByRole('button', { name: 'Granska Anna Berg' }));
    expect(screen.getByText('Ansvarsförsäkring')).toBeDefined();
  });
});

describe('Hem: Nya förfrågningar', () => {
  it('lists unread requests but not unread jobs marked as won', () => {
    const fresh = thread({ id: 'new', name: 'Nils Ny', status: 'ai', read: false });
    const won = thread({ id: 'won', name: 'Vera Vunnen', status: 'vunnen', read: false });
    const seen = thread({ id: 'seen', name: 'Lena Läst', status: 'ai', read: true });
    expect(unreadThreads([fresh, won, seen]).map(t => t.id)).toEqual(['new']);
    fx.state = { threads: [fresh, won, seen], drafts: {} };
    render(<HemPage />);
    expect(screen.getByText(/Nils Ny/)).toBeTruthy();
    expect(screen.queryByText(/Vera Vunnen/)).toBeNull();
  });
});

describe('Inkorgens antal: allt som väntar på dig', () => {
  const inCase = (id: string, conversation = id, choice: 'vantar' | null = null): NonNullable<Thread['case']> =>
    ({ kind: 'huvud', parentId: null, relatedId: null, completedAt: null, conversation: { id: conversation, title: null, links: [], choice: choice ? { state: choice, parentId: 'p' } : null, borrowed: [] } });

  it('is exactly the waiting threads without cases', () => {
    const threads = [thread({ id: 'a' }), thread({ id: 'b', status: 'oppnad' }), thread({ id: 'c', status: 'oppnad', autopilot: true }), thread({ id: 'd', status: 'vunnen' }), thread({ id: 'e', status: 'skickad' })];
    const drafts = { d: draft({ edited: true }), e: draft() };
    expect(waitingForPerson(threads, drafts)).toEqual(waitingThreads(threads));
  });

  it('counts a draft on a won case and a pending case choice, so it is never below Hem\'s Svarsutkast', () => {
    const threads = [
      thread({ id: 'a', case: inCase('a') }),
      thread({ id: 'won', status: 'vunnen', case: inCase('won') }),
      thread({ id: 'choice', status: 'skickad', case: inCase('choice', 'choice', 'vantar') }),
      thread({ id: 'quiet', status: 'vunnen', case: inCase('quiet') }),
    ];
    const drafts = { a: draft(), won: draft({ text: 'x', edited: true }), choice: draft({ text: '' }) };
    expect(waitingForPerson(threads, drafts).map(t => t.id)).toEqual(['a', 'won', 'choice']);
    expect(waitingThreads(threads).map(t => t.id)).toEqual(['a']);
    expect(pendingDraftThreads(threads, drafts)).toHaveLength(3);
    expect(waitingForPerson(threads, drafts).length).toBeGreaterThanOrEqual(pendingDraftThreads(threads, drafts).length);
  });

  it('counts a conversation with two waiting cases once', () => {
    const threads = [thread({ id: 'a', case: inCase('a', 'k') }), thread({ id: 'b', case: inCase('b', 'k') })];
    expect(waitingForPerson(threads, {})).toHaveLength(1);
  });
});

// IP-H: the Hem card "Kunden vill gå vidare" (flag IP_PROCEED_HEM, with PROCEED_CARD's part for the channel).
describe('IP-H: Kunden vill gå vidare on Hem', () => {
  const ev = { from: 'sys' as const, text: 'Anna vill gå vidare med prisuppskattning #1004 — Gärna tisdag', time: '10:00', sentAt: '2026-12-14T10:00:00Z' };
  const sent = thread({ status: 'skickad', msgs: [{ from: 'kund', text: 'Hej', time: '09:00' }, { from: 'vv', text: 'Offert', time: '09:30', quote: true }, ev] as never });
  // 'hem' stands for the flag IP_PROCEED_HEM; the other words are PROCEED_CARD's parts.
  const features = (parts: string[]) => ({ on: parts.includes('hem') ? ['IP_PROCEED_HEM'] : [], parts: { PROCEED_CARD: parts.filter(p => p !== 'hem') }, testCompany: true, testCompanies: true });
  afterEach(() => { fx.ws.features = undefined; fx.mode = 'real'; });

  it('lists the customer with the portal name, the card name and the message, and opens the conversation', () => {
    fx.ws.features = features(['email', 'hem']);
    fx.state = { threads: [sent], drafts: {} };
    render(<HemPage />);
    const card = screen.getByRole('button', { name: 'Öppna konversationen: Anna' });
    expect(within(card).getByText('Anna vill gå vidare med prisuppskattning #1004')).toBeTruthy();
    expect(within(card).getByText('Kund: Anna Berg')).toBeTruthy();
    expect(within(card).getByText('Meddelande: Gärna tisdag')).toBeTruthy();
    fireEvent.click(card);
    expect(fx.select).toHaveBeenCalledWith('t1');
  });

  it('is not there without IP_PROCEED_HEM, also with PROCEED_CARD on (today\'s Hem)', () => {
    fx.ws.features = features(['email']);
    fx.state = { threads: [sent], drafts: {} };
    render(<HemPage />);
    expect(screen.queryByText('Kunden vill gå vidare')).toBeNull();
  });
});
