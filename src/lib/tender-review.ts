// Pure, browser-safe review state of a tender for the new Anbud pages (flag VITE_NEW_UI). It only reads results the
// tender engine already produced; nothing here changes quantities, prices or totals.
import { NOT_SPECIFIED, type TenderInsights } from './tender-insights';
import { incompleteCostPosts, type calculateTenderCost, type CalculationSettings } from './tender-calculation';
import { sectionOfPost, TENDER_SECTIONS } from './tender-example-catalog';
import { postMeaning } from './tender-post-matching';

export type TenderCost = ReturnType<typeof calculateTenderCost>;
export type ReviewStepKey = 'underlag' | 'mangder' | 'kalkylposter' | 'risker' | 'exportera';
export type ReviewStep = { key: ReviewStepKey; nr: number; label: string; done: boolean; detail: string };
export type ReviewDocument = { error?: string | null; page_count?: number | null };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Five review steps derived from existing data. `cost` is null when the calculation has not run. */
export function tenderReviewSteps(o: {
  documents: ReviewDocument[]; insights: TenderInsights | null; cost: TenderCost | null; exportBlock: string | null;
}): ReviewStep[] {
  const docErrors = o.documents.filter(d => d.error).length;
  // A key field the documents do not state has nothing to cite; every stated value needs its source.
  const unsourced = o.insights ? o.insights.key_data.filter(k => k.value !== NOT_SPECIFIED && !k.source).length : null;
  const pages = o.documents.reduce((n, d) => n + (d.page_count ?? 0), 0);
  const underlagDone = o.documents.length > 0 && docErrors === 0 && unsourced === 0;
  const incomplete = o.cost ? incompleteCostPosts(o.cost) : null;
  const missingQty = incomplete ? incomplete.filter(p => p.missing === 'mängd').length : null;
  const missingPrice = incomplete ? incomplete.filter(p => p.missing === 'pris').length : null;
  const proposals = o.cost ? o.cost.proposals.length : null;
  const high = o.insights ? o.insights.risks.filter(r => r.severity === 'Hög').length : null;
  const steps: Omit<ReviewStep, 'nr'>[] = [
    { key: 'underlag', label: 'Underlag', done: underlagDone,
      detail: docErrors ? count(docErrors, 'fil med fel', 'filer med fel') : unsourced ? count(unsourced, 'uppgift saknar källa', 'uppgifter saknar källa') : pages ? `${pages} sidor lästa` : count(o.documents.length, 'fil', 'filer') },
    { key: 'mangder', label: 'Mängder', done: missingQty === 0,
      detail: missingQty === null ? 'Inte beräknade än' : missingQty ? `${missingQty} saknar mängd` : `${o.cost!.rows.length} poster` },
    { key: 'kalkylposter', label: 'Kalkylposter', done: missingPrice === 0 && proposals === 0,
      detail: missingPrice === null ? 'Inte beräknade än' : missingPrice ? `${missingPrice} saknar pris` : proposals ? count(proposals!, 'förslag att godkänna', 'förslag att godkänna') : 'Alla prissatta' },
    { key: 'risker', label: 'Risker och frågor', done: high === 0,
      detail: o.insights ? `${count(o.insights.risks.length, 'risk', 'risker')}, ${count(o.insights.questions.length, 'fråga', 'frågor')}${high ? `, ${high} höga` : ''}` : 'Inte analyserade än' },
    { key: 'exportera', label: 'Exportera', done: o.exportBlock === null, detail: 'PDF, Excel, frågor' },
  ];
  return steps.map((s, i) => ({ ...s, nr: i + 1 }));
}

/** Number of done steps and the first step left (1-based), or null when every step is done. */
export function reviewProgress(steps: ReviewStep[]) {
  const next = steps.find(s => !s.done);
  return { done: steps.filter(s => s.done).length, total: steps.length, next: next ?? null };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

/** The submission date read from the key field Anbudstid, or null when it states no date. */
export function tenderDeadline(insights: TenderInsights | null, now = new Date()) {
  const value = insights?.key_data.find(k => k.field === 'Anbudstid')?.value;
  if (!value || value === NOT_SPECIFIED) return null;
  let y: number, m: number, d: number;
  const iso = value.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const text = value.toLowerCase().match(/\b(\d{1,2})\s+(jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec)[a-zåäö]*\.?\s+(\d{4})\b/);
  if (iso) { y = Number(iso[1]); m = Number(iso[2]) - 1; d = Number(iso[3]); }
  else if (text) { y = Number(text[3]); m = MONTHS.indexOf(text[2]!); d = Number(text[1]); }
  else return null;
  const date = new Date(Date.UTC(y, m, d));
  if (date.getUTCMonth() !== m || date.getUTCDate() !== d) return null;
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((date.getTime() - today) / 86400000);
  return { iso: date.toISOString().slice(0, 10), days, label: `${d} ${MONTHS[m]}` };
}

export function deadlineText(days: number) {
  return days < 0 ? 'Sista dag har passerat' : days === 0 ? 'Lämnas i dag' : days === 1 ? 'Lämnas i morgon' : `Lämnas om ${days} dagar`;
}

/** Section subtotals for display, grouped exactly as the full calculation groups them. */
export function costSections(cost: TenderCost, settings: CalculationSettings) {
  const m = new Map<number, number>();
  for (const r of cost.rows) {
    const s = sectionOfPost(r.post, r.section, settings.post_types.find(t => t.id === r.type_id)?.section, postMeaning);
    m.set(s, (m.get(s) ?? 0) + (r.total ?? 0));
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([section, total]) => ({ section, label: TENDER_SECTIONS[section] ?? 'Övrigt', total }));
}

export type ReviewTodo = { kind: 'risk' | 'mangd' | 'pris' | 'fraga'; title: string; detail: string };

/** Things to look over: high risks, posts missing quantity or price, and a missing question deadline. */
export function tenderReviewTodos(insights: TenderInsights | null, cost: TenderCost | null): ReviewTodo[] {
  const todos: ReviewTodo[] = [];
  for (const r of insights?.risks ?? []) if (r.severity === 'Hög') {
    const where = [r.source.af_code, r.source.page ? `sida ${r.source.page}` : null].filter(Boolean).join(', ');
    todos.push({ kind: 'risk', title: r.title, detail: where || 'Källa i underlaget' });
  }
  for (const p of cost ? incompleteCostPosts(cost) : []) todos.push(p.missing === 'mängd'
    ? { kind: 'mangd', title: p.post, detail: 'Räknas inte in förrän du fyller i' }
    : { kind: 'pris', title: p.post, detail: 'Saknar pris i kalkylen' });
  const q = insights?.key_data.find(k => k.field === 'Sista dag för frågor');
  if (insights && (!q || q.value === NOT_SPECIFIED)) todos.push({ kind: 'fraga', title: 'Sista dag för frågor saknas', detail: 'Ej angivet i underlaget' });
  return todos;
}

export type CostRow = TenderCost['rows'][number];

/** Quantity review order of step 2: missing quantities first, then assumed ones, then the confirmed and counted rest. */
export function quantityReviewGroups(cost: TenderCost) {
  const all = [...cost.rows, ...cost.proposals];
  const missing = all.filter(r => r.needs_quantity);
  const assumed = all.filter(r => !r.needs_quantity && (r.level === 'Antagen' || !!r.estimated_quantity));
  const rest = all.filter(r => !missing.includes(r) && !assumed.includes(r));
  return { missing, assumed, rest, total: all.length };
}

/** Posts outside the total for want of a price (step 3), in calculation order. */
export function unpricedReviewPosts(cost: TenderCost) {
  const names = new Set(incompleteCostPosts(cost).filter(p => p.missing === 'pris').map(p => p.post));
  return [...cost.rows, ...cost.proposals].filter(r => names.has(r.post));
}
