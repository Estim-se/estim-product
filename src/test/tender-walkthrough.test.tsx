import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CalculationMatches } from '@/lib/tender-calculation';
import { TendersPageV2 } from '@/components/estim/v2/tenders-v2';
import { TenderCostTable } from '@/components/estim/tender-calculation';

const fx = vi.hoisted(() => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const settings = { hourly_rate: 600, material_markup: 10, list_discount: 20, establishment: 5, contingency: 5, example_values: false, post_types: [{ id: id(1), name: 'Takuttag', hours: 0.6, list_price: 60 }, { id: id(2), name: 'Stigarledning', hours: 0.2, list_price: 40 }] };
  const quantities = { rules: { operands: [], items: [], assumptions: [] }, items: [
    { post: 'Takuttag', quantity: '216', unit: 'st', rule: 'Test', calculation: '216', sources: [], certainty: 'Hög' },
    { post: 'Stigarledningar', quantity: '1', unit: 'm', rule: 'Tre trapphus.', calculation: '1', sources: [], certainty: 'Låg' },
  ], assumptions: [] };
  const matches = { bindings: [{ post: 'Takuttag', type_id: id(1), manual_hours: null, manual_list_price: null }, { post: 'Stigarledningar', type_id: id(2), manual_hours: null, manual_list_price: null }], demolition: null };
  return { settings, quantities, matches, save: vi.fn(async ({ data }: { data: { result: unknown } }) => data.result) };
});
vi.mock('@tanstack/react-start', () => ({ useServerFn: (f: unknown) => f }));
vi.mock('@/components/estim/workspace-context', () => ({ useWorkspace: () => ({ mode: 'real', data: { company: { id: 'test-company' } } }) }));
vi.mock('@/lib/company-logo.functions', () => ({ getCompanyBranding: async () => ({ companyName: 'Testföretag', logoUrl: null }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/tenders.functions', () => ({
  listTenders: async () => [{ id: 'tender', name: 'Brf Kvarnstenen', status: 'analysed', created_at: '2026-11-21' }],
  listTenderDocuments: async () => [{ id: 'file', tender_id: 'tender', file_name: 'AF.pdf', file_type: 'pdf', size: 10, path: 'p' }],
  cancelTenderUpload: vi.fn(), completeTender: vi.fn(), createTender: vi.fn(), openTenderDocument: vi.fn(),
}));
vi.mock('@/lib/tender-job.functions', () => ({ startTenderJob: vi.fn(), getTenderJob: async () => null, nudgeTenderJob: vi.fn(), rereadTenderJob: vi.fn(), recalculateTenderJob: vi.fn(), rerunTenderRisks: vi.fn() }));
vi.mock('@/lib/tender-insights.functions', () => ({ getTenderInsights: async () => null }));
vi.mock('@/lib/tender-quantities.functions', () => ({ getTenderQuantities: async () => ({ status: 'analysed', result: fx.quantities }) }));
vi.mock('@/lib/tender-watch.functions', () => ({ getTenderWatch: async () => ({ enabled: false }), markTenderWatchSeen: vi.fn(), refreshTenderWatch: vi.fn(), saveTenderWatchRegions: vi.fn(), updateTenderWatchHit: vi.fn() }));
vi.mock('@/lib/tender-calculation.functions', () => ({ getTenderCalculationSettings: async () => fx.settings, getTenderCalculationMatches: async () => fx.matches, saveTenderCalculationSettings: vi.fn(), saveTenderCalculationMatches: fx.save, matchTenderCalculation: vi.fn() }));
beforeEach(() => { fx.save.mockClear(); });
afterEach(cleanup);

function renderPage(search: { anbud?: string; steg?: number }) {
  const onNavigate = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><TendersPageV2 {...search} onNavigate={onNavigate} /></QueryClientProvider>);
  return onNavigate;
}

it('Klart, nästa steg goes to the next step and Tillbaka on step 1 returns to the tender page', async () => {
  const onNavigate = renderPage({ anbud: 'tender', steg: 1 });
  expect(await screen.findByText('Steg 1 av 5')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Klart, nästa steg' }));
  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ anbud: 'tender', steg: 2 }));
  fireEvent.click(screen.getByRole('button', { name: 'Tillbaka' }));
  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ anbud: 'tender' }));
});

it('step 2 without edits moves on without saving', async () => {
  const onNavigate = renderPage({ anbud: 'tender', steg: 2 });
  expect(await screen.findByLabelText('Mängd för Stigarledningar')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Klart, nästa steg' }));
  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ anbud: 'tender', steg: 3 }));
  expect(fx.save).not.toHaveBeenCalled();
});

it('step 2 saves the same bindings as the calculation table', async () => {
  const onNavigate = renderPage({ anbud: 'tender', steg: 2 });
  // Entering a quantity already counts the post in (tender-calculation rule), so confirm first, then enter it.
  fireEvent.click(await screen.findByRole('button', { name: 'Stämmer' }));
  fireEvent.change(screen.getByLabelText('Mängd för Stigarledningar'), { target: { value: '42' } });
  fireEvent.click(screen.getByRole('button', { name: 'Klart, nästa steg' }));
  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ anbud: 'tender', steg: 3 }));
  expect(fx.save).toHaveBeenCalledTimes(1);
  const saved = fx.save.mock.calls[0]![0].data.result;
  cleanup();

  // The same two edits in today's table.
  let table: CalculationMatches = fx.matches as CalculationMatches;
  const { rerender } = render(<TenderCostTable quantities={fx.quantities} settings={fx.settings} matches={table} onChange={m => { table = m; }} />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Bekräfta Stigarledningar' }));
  rerender(<TenderCostTable quantities={fx.quantities} settings={fx.settings} matches={table} onChange={m => { table = m; }} />);
  fireEvent.change(screen.getByLabelText('Mängd för Stigarledningar'), { target: { value: '42' } });
  expect(table.bindings.find(b => b.post === 'Stigarledningar')).toMatchObject({ manual_quantity: 42, quantity_confirmed: true });
  expect(saved).toEqual(table);
});

it('step 5 is blocked exactly like the export on the tender page', async () => {
  renderPage({ anbud: 'tender' });
  const today = await screen.findByRole('button', { name: 'Exportera' });
  expect((today as HTMLButtonElement).disabled).toBe(true);
  const reason = today.getAttribute('title');
  expect(reason).toBeTruthy();
  cleanup();
  renderPage({ anbud: 'tender', steg: 5 });
  const download = await screen.findByRole('button', { name: 'Ladda ner anbudet' });
  expect((download as HTMLButtonElement).disabled).toBe(true);
  expect(download.getAttribute('title')).toBe(reason);
});

it('step 3 with an empty catalog saves the same manual binding as the table and gives the post a total', async () => {
  const saved = { types: fx.settings.post_types, bindings: fx.matches.bindings };
  fx.settings.post_types = [];
  fx.matches.bindings = fx.matches.bindings.map(b => ({ ...b, type_id: null })) as unknown as typeof saved.bindings;
  try {
    const onNavigate = renderPage({ anbud: 'tender', steg: 3 });
    expect(await screen.findAllByText('Du har inga artiklar i anbudskatalogen än.')).not.toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Öppna kalkylinställningar' })).not.toHaveLength(0);
    expect(screen.getByRole('combobox', { name: 'Välj artikel för Takuttag' })).toHaveTextContent('Ange manuellt');
    fireEvent.change(screen.getByLabelText('Tid för Takuttag'), { target: { value: '0.5' } });
    fireEvent.change(screen.getByLabelText('Listpris för Takuttag'), { target: { value: '80' } });
    expect(await screen.findByText('Har pris')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Klart, nästa steg' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ anbud: 'tender', steg: 4 }));
    const walk = fx.save.mock.calls[0]![0].data.result as CalculationMatches;
    expect(walk.bindings.find(b => b.post === 'Takuttag')).toMatchObject({ type_id: null, manual_hours: 0.5, manual_list_price: 80 });
    cleanup();

    let table: CalculationMatches = fx.matches as CalculationMatches;
    const view = (m: CalculationMatches) => <TenderCostTable quantities={fx.quantities} settings={fx.settings} matches={m} onChange={n => { table = n; }} />;
    const { rerender } = render(view(table));
    fireEvent.change(screen.getByLabelText('Tid för Takuttag'), { target: { value: '0.5' } });
    rerender(view(table));
    fireEvent.change(screen.getByLabelText('Listpris för Takuttag'), { target: { value: '80' } });
    expect(walk).toEqual(table);
  } finally { fx.settings.post_types = saved.types; fx.matches.bindings = saved.bindings; }
});

it('step 3 choosing an article clears the manual values like the table', async () => {
  const saved = fx.matches.bindings;
  fx.matches.bindings = fx.matches.bindings.map(b => b.post === 'Takuttag' ? { ...b, type_id: null } : b) as unknown as typeof saved;
  try {
    const onNavigate = renderPage({ anbud: 'tender', steg: 3 });
    fireEvent.change(await screen.findByLabelText('Tid för Takuttag'), { target: { value: '0.5' } });
    fireEvent.change(screen.getByLabelText('Listpris för Takuttag'), { target: { value: '80' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Välj artikel för Takuttag' }), { target: { value: fx.settings.post_types[0]!.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Klart, nästa steg' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ anbud: 'tender', steg: 4 }));
    const walk = fx.save.mock.calls[0]![0].data.result as CalculationMatches;
    expect(walk.bindings.find(b => b.post === 'Takuttag')).toMatchObject({ type_id: fx.settings.post_types[0]!.id, manual_hours: null, manual_list_price: null });
    cleanup();

    let table: CalculationMatches = fx.matches as CalculationMatches;
    const view = (m: CalculationMatches) => <TenderCostTable quantities={fx.quantities} settings={fx.settings} matches={m} onChange={n => { table = n; }} />;
    const { rerender } = render(view(table));
    fireEvent.change(screen.getByLabelText('Tid för Takuttag'), { target: { value: '0.5' } });
    rerender(view(table));
    fireEvent.change(screen.getByLabelText('Listpris för Takuttag'), { target: { value: '80' } });
    rerender(view(table));
    fireEvent.change(screen.getByRole('combobox', { name: 'Posttyp för Takuttag' }), { target: { value: fx.settings.post_types[0]!.id } });
    expect(walk).toEqual(table);
  } finally { fx.matches.bindings = saved; }
});
