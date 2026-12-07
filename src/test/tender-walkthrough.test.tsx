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

it('step 3 with an empty catalog points to the calculation settings and asks for no time or price', async () => {
  const saved = { types: fx.settings.post_types, bindings: fx.matches.bindings };
  fx.settings.post_types = [];
  fx.matches.bindings = fx.matches.bindings.map(b => ({ ...b, type_id: null })) as unknown as typeof saved.bindings;
  try {
    renderPage({ anbud: 'tender', steg: 3 });
    expect(await screen.findAllByText('Du har inga artiklar i anbudskatalogen än.')).not.toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Öppna kalkylinställningar' })).not.toHaveLength(0);
    expect(screen.getAllByRole('combobox', { name: 'Välj artikel för Takuttag' })).toHaveLength(1);
    // The calculation prices a post only through its catalog article, so time and price would change nothing.
    expect(screen.queryByLabelText(/^Tid för /)).toBeNull();
    expect(screen.queryByLabelText(/^Listpris för /)).toBeNull();
  } finally { fx.settings.post_types = saved.types; fx.matches.bindings = saved.bindings; }
});

it('step 3 asks for time and price once the post has a catalog article', async () => {
  const saved = fx.matches.bindings;
  fx.matches.bindings = fx.matches.bindings.map(b => b.post === 'Takuttag' ? { ...b, type_id: null } : b) as unknown as typeof saved;
  try {
    renderPage({ anbud: 'tender', steg: 3 });
    const picker = await screen.findByRole('combobox', { name: 'Välj artikel för Takuttag' });
    expect(screen.queryByLabelText('Tid för Takuttag')).toBeNull();
    expect(screen.queryByLabelText('Listpris för Takuttag')).toBeNull();
    fireEvent.change(picker, { target: { value: fx.settings.post_types[0]!.id } });
    expect(await screen.findByLabelText('Tid för Takuttag')).toBeInTheDocument();
    expect(screen.getByLabelText('Listpris för Takuttag')).toBeInTheDocument();
  } finally { fx.matches.bindings = saved; }
});
