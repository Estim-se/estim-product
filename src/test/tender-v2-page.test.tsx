import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { calculateTenderCost } from '@/lib/tender-calculation';
import { TendersPageV2 } from '@/components/estim/v2/tenders-v2';

const fx = vi.hoisted(() => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const settings = { hourly_rate: 600, material_markup: 10, list_discount: 20, establishment: 5, contingency: 5, example_values: false, post_types: [{ id: id(1), name: 'Takuttag', hours: 0.6, list_price: 60 }, { id: id(2), name: 'Datauttag', hours: 0.7, list_price: 200 }] };
  const quantities = { rules: { operands: [], items: [], assumptions: [] }, items: [['Takuttag', '216'], ['Datauttag', '108']].map(([post, q]) => ({ post, quantity: q, unit: 'st', rule: 'Test', calculation: q, sources: [], certainty: 'Hög' })), assumptions: [] };
  const matches = { bindings: [{ post: 'Takuttag', type_id: id(1), manual_hours: null, manual_list_price: null }, { post: 'Datauttag', type_id: id(2), manual_hours: null, manual_list_price: null }], demolition: null };
  return { settings, quantities, matches };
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
vi.mock('@/lib/tender-calculation.functions', () => ({ getTenderCalculationSettings: async () => fx.settings, getTenderCalculationMatches: async () => fx.matches, saveTenderCalculationSettings: vi.fn(), saveTenderCalculationMatches: vi.fn(), matchTenderCalculation: vi.fn() }));
afterEach(cleanup);

function renderPage(search: { anbud?: string } = {}) {
  const onNavigate = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><TendersPageV2 {...search} onNavigate={onNavigate} /></QueryClientProvider>);
  return onNavigate;
}
const expected = `${Math.round(calculateTenderCost(fx.quantities, fx.settings, fx.matches).total).toLocaleString('sv-SE')} kr`;

it('renders the tender list with the calculated total, and a click sets ?anbud=', async () => {
  const onNavigate = renderPage();
  expect(await screen.findByText('Brf Kvarnstenen')).toBeTruthy();
  expect((await screen.findByTestId('tender-card-total')).textContent).toBe(expected);
  fireEvent.click(screen.getByRole('button', { name: 'Öppna Brf Kvarnstenen' }));
  expect(onNavigate).toHaveBeenCalledWith({ anbud: 'tender' });
});
it('shows the same total on the tender page', async () => {
  renderPage({ anbud: 'tender' });
  expect((await screen.findByTestId('tender-detail-total')).textContent).toBe(expected);
  expect(screen.getByRole('button', { name: 'Visa hela kalkylen' })).toBeTruthy();
});
