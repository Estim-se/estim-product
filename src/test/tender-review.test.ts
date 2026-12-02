import { expect, it } from 'vitest';
import { calculateTenderCost, type CalculationSettings, type CalculationMatches } from '@/lib/tender-calculation';
import type { TenderQuantities } from '@/lib/tender-quantities';
import { TENDER_KEY_FIELDS, NOT_SPECIFIED, type TenderInsights } from '@/lib/tender-insights';
import { reviewProgress, tenderDeadline, tenderReviewSteps, tenderReviewTodos } from '@/lib/tender-review';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const src = { document_id: id(9), page: 2, af_code: 'AFC.452', evidence: 'Vite' };
const insights = (over: Partial<TenderInsights> = {}): TenderInsights => ({
  key_data: TENDER_KEY_FIELDS.map(field => field === 'Anbudstid' ? { field, value: '2027-01-15', source: src } : field === 'Sista dag för frågor' ? { field, value: NOT_SPECIFIED, source: null } : { field, value: 'X', source: src }),
  risks: [], questions: [], ...over,
});
const settings: CalculationSettings = { hourly_rate: 600, material_markup: 0, list_discount: 0, establishment: 0, contingency: 0, example_values: false, post_types: [{ id: id(1), name: 'Takuttag', hours: 1, list_price: 100 }] };
const item = (post: string, q: string) => ({ post, quantity: q, unit: 'st' as const, rule: 'Test', calculation: q, sources: [], certainty: 'Hög' as const });
const quantities = (posts: string[]): TenderQuantities => ({ rules: { operands: [], items: [], assumptions: [] }, items: posts.map(p => item(p, '2')), assumptions: [] });
const matches = (posts: string[]): CalculationMatches => ({ bindings: posts.map(p => ({ post: p, type_id: p === 'Takuttag' ? id(1) : null, manual_hours: null, manual_list_price: null })), demolition: null });

it('marks every step done when sources, quantities, prices, risks and export are complete', () => {
  const cost = calculateTenderCost(quantities(['Takuttag']), settings, matches(['Takuttag']));
  const steps = tenderReviewSteps({ documents: [{ page_count: 10 }], insights: insights(), cost, exportBlock: null });
  expect(steps.map(s => s.done)).toEqual([true, true, true, true, true]);
  expect(reviewProgress(steps)).toMatchObject({ done: 5, total: 5, next: null });
});
it('leaves Underlag open when a stated key value has no source or a document has an error', () => {
  const ins = insights(); ins.key_data[0] = { ...ins.key_data[0]!, source: null };
  expect(tenderReviewSteps({ documents: [{}], insights: ins, cost: null, exportBlock: null })[0]!.done).toBe(false);
  expect(tenderReviewSteps({ documents: [{ error: 'Fel' }], insights: insights(), cost: null, exportBlock: null })[0]!.done).toBe(false);
});
it('leaves Kalkylposter open for an unmatched proposal and counts high risks', () => {
  const cost = calculateTenderCost(quantities(['Takuttag', 'Okänd post']), settings, matches(['Takuttag', 'Okänd post']));
  const high = { title: 'Vite', description: 'd', source: src, deviation: null, consequence: 'Pengar' as const, severity: 'Hög' as const, suggestion: 'Prissätt' as const };
  const steps = tenderReviewSteps({ documents: [{}], insights: insights({ risks: [high] }), cost, exportBlock: 'Spärrad' });
  expect(steps.find(s => s.key === 'kalkylposter')!.done).toBe(false);
  expect(steps.find(s => s.key === 'risker')!.done).toBe(false);
  expect(steps.find(s => s.key === 'exportera')!.done).toBe(false);
  expect(reviewProgress(steps).next?.key).toBe('kalkylposter');
  const todos = tenderReviewTodos(insights({ risks: [high] }), cost);
  expect(todos.map(t => t.kind)).toEqual(['risk', 'pris', 'fraga']);
  expect(todos[0]!.detail).toBe('AFC.452, sida 2');
});
it('does not mark calculation steps done before the calculation has run', () => {
  const steps = tenderReviewSteps({ documents: [{}], insights: null, cost: null, exportBlock: null });
  expect(steps.slice(1, 4).map(s => s.done)).toEqual([false, false, false]);
});
it('reads the deadline from Anbudstid as ISO or Swedish date and counts days left', () => {
  const now = new Date(2026, 11, 1);
  expect(tenderDeadline(insights(), now)).toMatchObject({ iso: '2027-01-15', days: 45, label: '15 jan' });
  const sv = insights(); sv.key_data = sv.key_data.map(k => k.field === 'Anbudstid' ? { ...k, value: 'Senast 4 december 2026 kl 12.00' } : k);
  expect(tenderDeadline(sv, now)?.days).toBe(3);
  const none = insights(); none.key_data = none.key_data.map(k => k.field === 'Anbudstid' ? { ...k, value: NOT_SPECIFIED } : k);
  expect(tenderDeadline(none, now)).toBeNull();
});
