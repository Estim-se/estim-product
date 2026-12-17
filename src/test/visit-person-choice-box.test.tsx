import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { initialThreads } from '@/data/inbox';
const fx = vi.hoisted(() => ({ enabled: true, canReject: false, draft: null as null | { text: string; busy?: boolean }, start: vi.fn(), edit: vi.fn(), reject: vi.fn(), refresh: vi.fn() }));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/visit-person-choice.functions', () => ({ rejectVisit: fx.reject }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', refresh: fx.refresh, data: { company: { name: 'Volt' }, features: { on: [], parts: { VISIT_PERSON_CHOICE: fx.enabled ? ['email'] : [] }, testCompany: true, testCompanies: true }, visitRecommendations: { t1: { scope: 'scope', canReject: fx.canReject } } } }) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: fx.draft ? { t1: fx.draft } : {} }, actions: { startDraft: fx.start, editDraft: fx.edit } }) }));
import { VisitPersonChoiceBox } from '@/components/estim/visit-person-choice-box';
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); fx.enabled = true; fx.canReject = false; fx.draft = null; });
function show() {
  const base = initialThreads()[0];
  if (!base) throw new Error('fixture');
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}><VisitPersonChoiceBox thread={{ ...base, id: 't1', ch: 'email', name: 'Anna', job: 'Badrumsrenovering och elcentral' }} /></QueryClientProvider>);
}
function chooseTime() {
  fireEvent.click(screen.getByRole('button', { name: /^Datum 1$/ }));
  fireEvent.click(screen.getByRole('button', { name: /Go to the Next Month/ }));
  const day = screen.getAllByRole('button').find(b => b.getAttribute('data-day') && !(b as HTMLButtonElement).disabled);
  if (!day) throw new Error('No future day');
  fireEvent.click(day);
  fireEvent.change(screen.getByLabelText('Timme 1'), { target: { value: '09' } });
  fireEvent.change(screen.getByLabelText('Minut 1'), { target: { value: '00' } });
}
describe('person-selected visit proposals', () => {
  it('shows the choice again in place when regeneration replaces a chosen visit', () => {
    const view = show(); chooseTime();
    fireEvent.click(screen.getByRole('button', { name: 'Lägg förslaget i utkastet' }));
    fx.draft = { text: fx.start.mock.calls[0]?.[2] as string };
    const base = initialThreads()[0];
    if (!base) throw new Error('fixture');
    const content = () => <QueryClientProvider client={new QueryClient()}><VisitPersonChoiceBox thread={{ ...base, id: 't1', ch: 'email' }} /></QueryClientProvider>;
    view.rerender(content());
    expect(screen.queryByText('Platsbesök rekommenderas för:')).toBeNull();
    fx.draft = { text: 'Nytt AI-utkast utan valt platsbesök.' };
    view.rerender(content());
    expect(screen.getByText('Platsbesök rekommenderas för:')).toBeTruthy();
  });
  it('does not recommend again when reopening a saved draft with a chosen visit', () => {
    fx.draft = { text: 'Offert 4969 kr.\n\nVi föreslår ett platsbesök för att gå igenom Uttag och laddbox.\nPassar fredag 18 december kl. 16:00?' };
    const view = show();
    expect(screen.queryByText('Platsbesök rekommenderas för:')).toBeNull();
    view.unmount(); show();
    expect(screen.queryByText('Platsbesök rekommenderas för:')).toBeNull();
    expect(fx.start).not.toHaveBeenCalled();
  });
  it('in the button row a chosen visit stays with "Ändra tider", which replaces the proposal', () => {
    const base = initialThreads()[0];
    if (!base) throw new Error('fixture');
    fx.draft = { text: 'Offert 4969 kr.\n\nVi föreslår ett platsbesök för att titta på förutsättningarna på plats.\nPassar fredag 18 december kl. 16:00?\n\nMed vänlig hälsning\nVolt' };
    render(<QueryClientProvider client={new QueryClient()}><VisitPersonChoiceBox panelHeading thread={{ ...base, id: 't1', ch: 'email', name: 'Anna', job: 'Uttag' }} /></QueryClientProvider>);
    expect(screen.getByText('Förslag på platsbesök ligger i utkastet.')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Föreslagna tider' }).textContent).toBe('fredag 18 december kl. 16:00');
    expect(screen.queryByRole('button', { name: 'Inget platsbesök behövs' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ändra tider' }));
    chooseTime();
    fireEvent.click(screen.getByRole('button', { name: 'Byt förslaget i utkastet' }));
    const text = fx.edit.mock.calls[0]?.[1] as string;
    expect(text.match(/Vi föreslår ett platsbesök/g)).toHaveLength(1);
    expect(text).not.toContain('kl. 16:00');
    expect(text).toContain('kl. 09:00');
    expect(text).toContain('Offert 4969 kr.');
    expect(text.trimEnd().endsWith('Med vänlig hälsning\nVolt')).toBe(true);
    expect(fx.reject).not.toHaveBeenCalled();
  });
  it('creates no draft before a valid time and hides the whole entry while off', () => {
    fx.enabled = false;
    const view = show();
    expect(screen.queryByText('Platsbesök rekommenderas för:')).toBeNull();
    view.unmount(); fx.enabled = true; show();
    expect((screen.getByRole('button', { name: 'Lägg förslaget i utkastet' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Inget platsbesök behövs' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fx.start).not.toHaveBeenCalled();
  });
  it('adds only a chosen-time draft, never calls rejection or any delivery action', () => {
    show();
    chooseTime();
    fireEvent.click(screen.getByRole('button', { name: 'Lägg förslaget i utkastet' }));
    expect(fx.start).toHaveBeenCalledWith('t1', 'email', expect.stringContaining('kl. 09:00'));
    expect(fx.reject).not.toHaveBeenCalled();
  });
  it('keeps quote explanation and person text when adding the visit', () => {
    fx.draft = { text: 'Hej Anna!\n\nMin egen offerttext: priset är 4 969 kr utifrån dina uppgifter.\n\nMed vänlig hälsning\nVolt' };
    show(); chooseTime();
    fireEvent.click(screen.getByRole('button', { name: 'Lägg förslaget i utkastet' }));
    const text = fx.edit.mock.calls[0]?.[1] as string;
    expect(text).toContain('Min egen offerttext: priset är 4 969 kr utifrån dina uppgifter.');
    expect(text).toContain('Vi föreslår ett platsbesök');
    expect(text.endsWith('Med vänlig hälsning\nVolt')).toBe(true);
    expect(fx.start).not.toHaveBeenCalled(); expect(fx.reject).not.toHaveBeenCalled();
  });
  it('rejects via persistence without replacing text and refreshes only after success', async () => {
    fx.canReject = true; fx.draft = { text: 'Min egen text' }; fx.reject.mockResolvedValue({ ok: true });
    show(); fireEvent.click(screen.getByRole('button', { name: 'Inget platsbesök behövs' }));
    await vi.waitFor(() => expect(fx.refresh).toHaveBeenCalled());
    expect(fx.reject).toHaveBeenCalledWith({ data: { threadId: 't1', channel: 'email', scope: 'scope' } });
    expect(fx.edit).not.toHaveBeenCalled(); expect(fx.start).not.toHaveBeenCalled();
  });
});