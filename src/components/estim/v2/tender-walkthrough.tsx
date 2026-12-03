import { useEffect, useMemo, useState } from 'react';
import { NOT_SPECIFIED, type TenderInsights } from '@/lib/tender-insights';
import { calculateTenderCost, incompleteWarning, incompleteCostPosts, type CalculationSettings } from '@/lib/tender-calculation';
import { quantityReviewGroups, tenderReviewSteps, unpricedReviewPosts, type CostRow, type TenderCost } from '@/lib/tender-review';
import { tenderBundleNames } from '@/lib/tender-export-zip';
import { tenderSize, type Tender, type TenderDocument } from '@/lib/tenders';
import { Card } from './layout';
import { Btn, Pill } from './controls';
import { Icon } from '../icon';
import { TenderCalcCard, kr } from './tender-calc-card';
import { TenderCostTable } from '../tender-calculation';
import { TenderRiskSheet } from '../tender-insights';
import { TenderExport } from '../tender-export';
import { useTenderCalculationDraft, type CalculationBindingPatch } from '../use-tender-calculation-draft';
import type { TenderWorkspace } from '../use-tender-workspace';

type Nav = (s: { anbud?: string; steg?: number }) => void;
type Props = { w: TenderWorkspace; tender: Tender; steg: number; insights: TenderInsights | null; quantities: unknown; onNavigate: Nav; onOpenSettings?: () => void };
type Draft = ReturnType<typeof useTenderCalculationDraft>;
type Calc = { d: Draft; settings: CalculationSettings; cost: TenderCost; saved: TenderCost } | null;

const TITLES = ['Underlag', 'Mängder', 'Kalkylposter', 'Risker och frågor', 'Exportera'];
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const visitedKey = (id: string) => `estim.anbud.steg.${id}`;

/** Visited steps of one tender on this device; storage can be unavailable, so every access is guarded. */
function useVisited(id: string, steg: number) {
  const [visited, setVisited] = useState<number[]>([]);
  useEffect(() => {
    let list: number[] = [];
    try { const raw = JSON.parse(window.localStorage.getItem(visitedKey(id)) ?? '[]'); if (Array.isArray(raw)) list = raw.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 5); } catch { list = []; }
    if (!list.includes(steg)) list = [...list, steg];
    setVisited(list);
    try { window.localStorage.setItem(visitedKey(id), JSON.stringify(list)); } catch { /* not stored on this device */ }
  }, [id, steg]);
  return visited;
}

function sourceText(source: TenderInsights['key_data'][number]['source'], documents: TenderDocument[]) {
  if (!source) return null;
  const file = documents.find(d => d.id === source.document_id)?.file_name;
  return [source.af_code, source.page ? `sida ${source.page}` : null, file].filter(Boolean).join(', ') || null;
}

/** "Gå igenom anbudet": one review step per page, selected through ?steg=. */
export function TenderWalkthrough(props: Props) {
  return props.w.real && props.quantities ? <WithCalculation {...props} /> : <Frame {...props} calc={null} />;
}

function WithCalculation(props: Props) {
  const d = useTenderCalculationDraft(props.tender.id, props.w.company);
  const settings = d.settings.data;
  const costs = useMemo(() => {
    if (!settings || !d.draft || !d.stored.data) return null;
    try { return { cost: calculateTenderCost(props.quantities, settings, d.draft), saved: calculateTenderCost(props.quantities, settings, d.stored.data) }; } catch { return null; }
  }, [settings, d.draft, d.stored.data, props.quantities]);
  const calc: Calc = costs && settings ? { d, settings, ...costs } : null;
  return <Frame {...props} calc={calc} />;
}

function Frame({ w, tender, steg, insights, quantities, onNavigate, onOpenSettings, calc }: Props & { calc: Calc }) {
  const visited = useVisited(tender.id, steg);
  const [risk, setRisk] = useState<TenderInsights['risks'][number] | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => { setAll(false); window.scrollTo?.({ top: 0 }); }, [steg]);
  const docs = w.fileRows;
  const steps = tenderReviewSteps({ documents: docs, insights, cost: calc?.cost ?? null, exportBlock: w.exportBlock });
  const pages = docs.reduce((n, x) => n + (x.page_count ?? 0), 0);
  const busy = calc?.d.busy ?? false;

  const leave = async (to: { anbud: string; steg?: number }) => {
    if (calc && !(await calc.d.saveIfChanged())) return;
    onNavigate(to);
  };
  const openSettings = async () => {
    if (calc && !(await calc.d.saveIfChanged())) return;
    onOpenSettings?.();
    onNavigate({ anbud: tender.id });
  };
  const back = () => void leave(steg > 1 ? { anbud: tender.id, steg: steg - 1 } : { anbud: tender.id });

  const qty = calc ? quantityReviewGroups(calc.saved) : null;
  const unpriced = calc ? unpricedReviewPosts(calc.saved) : [];
  const counted = calc ? [...calc.cost.rows, ...calc.cost.proposals].filter(x => !x.option) : [];
  const pricedNow = counted.filter(x => x.total !== null).length;
  const missingPrice = calc ? incompleteCostPosts(calc.cost).filter(p => p.missing === 'pris').length : 0;
  const risks = insights?.risks ?? [], high = risks.filter(r => r.severity === 'Hög').length;
  const summary = steg === 1 ? (pages ? `estim har läst ${pages} sidor. Kontrollera nyckeluppgifterna.` : `${count(docs.length, 'fil', 'filer')} i underlaget. Kontrollera nyckeluppgifterna.`)
    : steg === 2 ? (qty ? (qty.missing.length + qty.assumed.length ? `${qty.total} mängder. ${qty.missing.length + qty.assumed.length} behöver dig, resten är bekräftade eller räknade.` : `${qty.total} mängder, alla bekräftade eller räknade.`) : 'Mängderna är inte beräknade än.')
    : steg === 3 ? (calc ? (missingPrice ? `${pricedNow} av ${counted.length} poster har pris. Fyll i de ${missingPrice} som saknas.` : `Alla ${counted.length} poster har pris.`) : 'Kalkylen är inte beräknad än.')
    : steg === 4 ? (insights ? `${count(risks.length, 'risk', 'risker')}, ${high} ${high === 1 ? 'hög' : 'höga'}. ${count(insights.questions.length, 'fråga', 'frågor')} till beställaren.` : 'Risker och frågor är inte analyserade än.')
    : w.exportBlock ? w.exportBlock : calc && !calc.cost.complete ? incompleteWarning(incompleteCostPosts(calc.cost).length) : 'Allt är granskat. Ladda ner och skicka in.';

  const change = (post: string, patch: CalculationBindingPatch) => calc?.d.change(post, patch);
  const live = (post: string) => calc?.cost.rows.find(r => r.post === post) ?? calc?.cost.proposals.find(r => r.post === post);
  const binding = (post: string) => calc?.d.draft?.bindings.find(b => b.post === post);

  return <div className="v2-page v2-walk">
    <header className="v2-walk-band">
      <div className="v2-walk-top">
        <Btn variant="link" icon="x" className="v2-walk-close" disabled={busy} onClick={() => void leave({ anbud: tender.id })}>Spara och stäng</Btn>
        <span className="v2-walk-name truncate">{tender.name}</span>
      </div>
      <div className="v2-walk-bar" role="progressbar" aria-label={`Steg ${steg} av 5`} aria-valuemin={1} aria-valuemax={5} aria-valuenow={steg}>
        {TITLES.map((t, i) => <span key={t} className="v2-walk-seg" data-state={i + 1 === steg ? 'current' : visited.includes(i + 1) || i + 1 < steg ? 'visited' : 'todo'} />)}
      </div>
      <p className="v2-walk-count">Steg {steg} av 5</p>
      <h1>{TITLES[steg - 1]}</h1>
      <p className="v2-walk-sum">{summary}</p>
    </header>

    <div className="v2-walk-grid">
      <div className="v2-walk-main">
        {calc?.d.message && <p role="status" className="v2-note">{calc.d.message}</p>}

        {steg === 1 && <>
          {insights ? <>
            <div className="v2-walk-keys">{insights.key_data.filter(k => k.value !== NOT_SPECIFIED).map(k => {
              const ref = sourceText(k.source, docs);
              const doc = k.source ? docs.find(d => d.id === k.source!.document_id) : undefined;
              return <Card key={k.field} className="v2-walk-key"><b>{k.field}</b><span>{k.value}</span>
                {k.source?.flag || !ref ? <span><Pill tone="risk">Källa saknas</Pill></span> : doc ? <button type="button" className="v2-walk-ref v2-walk-ref-btn" aria-label={`Öppna källa: ${ref}`} onClick={() => void w.open(doc, k.source?.page ?? undefined)}><Icon name="doc" />{ref}</button> : <span className="v2-walk-ref">{ref}</span>}</Card>;
            })}</div>
            {insights.key_data.filter(k => k.value === NOT_SPECIFIED).map(k => <Card key={k.field} className="v2-walk-card">
              <span><Pill tone="warn">Saknas i underlaget</Pill></span><b className="v2-walk-title">{k.field}</b>
            </Card>)}
          </> : <Card><p className="v2-muted">Nyckeluppgifterna är inte lästa än.</p></Card>}
          <Card><h2 className="v2-walk-h2">Filer</h2><div className="v2-tiles">
            {docs.length ? docs.map(x => <div key={x.id} className="v2-tile v2-file"><div className="min-w-0"><b className="block truncate">{x.file_name}</b><span className="v2-muted">{x.file_type.toUpperCase()} · {tenderSize(x.size)}{x.page_count ? ` · ${x.page_count} sidor` : ''}</span>{x.error && <span className="block v2-risk-text">{x.error}</span>}</div>
              <Btn aria-label={`Öppna ${x.file_name}`} onClick={() => void w.open(x)}>Öppna</Btn></div>) : <p className="v2-muted">Inga filer sparade.</p>}
          </div></Card>
        </>}

        {steg === 2 && (!calc || !qty ? <Card><p className="v2-muted">Mängderna är inte beräknade än.</p></Card> : <fieldset disabled={busy} className="v2-walk-cards">
          {qty.missing.map(r => <QuantityCard key={r.post} row={live(r.post) ?? r} kind="missing" manual={binding(r.post)?.manual_quantity} onChange={change} />)}
          {qty.assumed.map(r => <QuantityCard key={r.post} row={live(r.post) ?? r} kind="assumed" manual={binding(r.post)?.manual_quantity} onChange={change} />)}
          {qty.rest.length > 0 && <Card><button type="button" className="v2-walk-toggle" aria-expanded={all} onClick={() => setAll(!all)}><b>Bekräftade och räknade</b><span className="v2-muted">{qty.rest.length} st <Icon name="chev" /></span></button>
            {all && <div className="v2-walk-list">{qty.rest.map(r => <div key={r.post}><span>{r.post}</span><b>{r.quantity.replace('.', ',')} {r.unit}</b></div>)}</div>}</Card>}
        </fieldset>)}

        {steg === 3 && (!calc ? <Card><p className="v2-muted">Kalkylen är inte beräknad än.</p></Card> : <fieldset disabled={busy} className="v2-walk-cards">
          {unpriced.length === 0 && <Card><p className="v2-muted">Alla poster har pris.</p></Card>}
          {unpriced.map(saved => { const r = live(saved.post) ?? saved; const typed = calc.settings.post_types.some(t => t.id === r.type_id);
            // Time and price are asked for only once the post has an article: the calculation ignores them without one.
            return <Card key={r.post} className="v2-walk-card">
              <div className="v2-walk-head"><b className="v2-walk-title">{r.post}</b><span className="v2-muted">{r.quantity.replace('.', ',')} {r.unit}</span></div>
              {r.total !== null ? <span><Pill tone="ok" icon="check">Har pris</Pill></span> : null}
              <p className="v2-muted">Ingen av dina artiklar matchade automatiskt.</p>
              <div className="v2-walk-price">
                <label className="v2-walk-field"><span>Välj artikel</span><select className="v2-input" aria-label={`Välj artikel för ${r.post}`} value={typed ? r.type_id ?? '' : ''} onChange={e => change(r.post, { type_id: e.target.value || null, manual_hours: null, manual_list_price: null })}>
                  <option value="">Välj artikel</option>{calc.settings.post_types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
                {typed && <div className="v2-walk-pair">
                  <label className="v2-walk-field"><span>Timmar per enhet</span><input className="v2-input" type="number" min="0" max="10000" step="0.000001" aria-label={`Tid för ${r.post}`} value={r.hours_per_unit ?? ''} onChange={e => change(r.post, { manual_hours: e.target.value === '' ? null : Number(e.target.value) })} /></label>
                  <label className="v2-walk-field"><span>Listpris per enhet, kr</span><input className="v2-input" type="number" min="0" max="100000000" step="0.000001" aria-label={`Listpris för ${r.post}`} value={r.list_price ?? ''} onChange={e => change(r.post, { manual_list_price: e.target.value === '' ? null : Number(e.target.value) })} /></label>
                </div>}
                {calc.settings.post_types.length === 0 && <div className="v2-walk-empty"><p className="v2-muted">Du har inga artiklar i anbudskatalogen än.</p>
                  <Btn variant="tonal" onClick={() => void openSettings()}>Öppna kalkylinställningar</Btn></div>}
              </div>
            </Card>; })}
          <Btn variant="tonal" className="w-full" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Dölj alla poster' : 'Visa alla poster'}</Btn>
          {all && calc.d.draft && <Card className="v2-walk-table"><TenderCostTable quantities={quantities} settings={calc.settings} matches={calc.d.draft} documents={docs} onChange={calc.d.setDraft} /></Card>}
        </fieldset>)}

        {steg === 4 && (!insights ? <Card><p className="v2-muted">Risker och frågor är inte analyserade än.</p></Card> : <div className="v2-walk-cards">
          {[...risks].sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]).map((r, i) => { const ref = sourceText(r.source, docs);
            return <Card as="article" key={i} className="v2-walk-risk"><button type="button" className="v2-walk-open" onClick={() => setRisk(r)}>
              <span>{r.severity === 'Hög' ? <Pill tone="risk">Hög risk</Pill> : r.severity === 'Medel' ? <Pill tone="warn">Medel</Pill> : <Pill grey>Låg</Pill>}</span>
              <b className="v2-walk-title">{r.title}</b><span className="v2-muted">{r.impact || r.description}</span>{ref && <span className="v2-walk-ref">{ref}</span>}
            </button></Card>; })}
          {risks.length === 0 && <Card><p className="v2-muted">Inga risker identifierade.</p></Card>}
          <h2 className="v2-sec-title">Frågor till beställaren</h2>
          {insights.questions.length ? <ol className="v2-walk-questions">{insights.questions.map((q, i) => <li key={i}><Card className="v2-walk-card"><p className="m-0">{q.question}</p>{sourceText(q.source, docs) && <span className="v2-walk-ref">{sourceText(q.source, docs)}</span>}</Card></li>)}</ol>
            : <Card><p className="v2-muted">Inga frågor identifierade.</p></Card>}
          <TenderRiskSheet risk={risk} documents={docs} onClose={() => setRisk(null)} />
        </div>)}

        {steg === 5 && <div className="v2-walk-cards">
          <Card className="v2-walk-card">{calc ? <>
            <span className="v2-muted">{calc.cost.complete ? 'Anbudssumma exkl. moms' : 'Delsumma exkl. moms'}</span>
            <p className="v2-calc-total" data-testid="tender-walk-total">{kr(calc.cost.total)}</p>
            <span className="v2-muted">{count(counted.length, 'post', 'poster')}, {Math.round(calc.cost.total_hours).toLocaleString('sv-SE')} timmar</span>
          </> : <p className="v2-muted">Kalkylen är inte beräknad än.</p>}</Card>
          <Card><h2 className="v2-walk-h2">I nedladdningen</h2><ul className="v2-walk-zip">
            {(() => { const n = tenderBundleNames(tender.name); return [['Anbud som PDF med er logga', n.pdf], ['Kalkyl i Excel med formler', n.xlsx], ['Frågor till beställaren', n.questions]].map(([label, file]) => <li key={label}><Icon name="check" /><span><b>{label}</b><span className="block v2-muted">{file}</span></span></li>); })()}
          </ul></Card>
          {w.exportBlock && <p role="alert" className="v2-note v2-note-risk">{w.exportBlock}</p>}
        </div>}
      </div>
      <aside className="v2-walk-side"><TenderCalcCard cost={calc?.cost ?? null} settings={calc?.settings} /></aside>
    </div>

    <footer className="v2-walk-foot">
      <Btn variant="tonal" disabled={busy} onClick={back}>Tillbaka</Btn>
      {steg < 5 ? <Btn variant="primary" disabled={busy} onClick={() => void leave({ anbud: tender.id, steg: steg + 1 })}>{busy ? 'Sparar…' : 'Klart, nästa steg'}</Btn>
        : !w.real ? <Btn variant="primary" disabled>Ladda ner anbudet</Btn>
        : w.exportBlock ? <Btn variant="primary" disabled title={w.exportBlock}>Ladda ner anbudet</Btn>
        : <span className="v2-walk-export"><TenderExport key={`${w.company}-${tender.id}`} id={tender.id} name={tender.name} label="Ladda ner anbudet" insights={w.insights.data?.status === 'analysed' ? w.insights.data.result : null} quantities={w.quantities.data?.status === 'analysed' ? w.quantities.data.result : null} documents={w.fileRows} /></span>}
    </footer>
    <span className="sr-only" aria-live="polite">{steps[steg - 1]?.done ? `${TITLES[steg - 1]} är klart` : ''}</span>
  </div>;
}

const SEVERITY = { Hög: 0, Medel: 1, Låg: 2 } as const;

function QuantityCard({ row: r, kind, manual, onChange }: { row: CostRow; kind: 'missing' | 'assumed'; manual: number | null | undefined; onChange: (post: string, patch: CalculationBindingPatch) => void }) {
  const [edit, setEdit] = useState(kind === 'missing');
  const value = manual ?? (r.estimated_quantity ? r.quantity : '');
  return <Card className="v2-walk-card">
    <span>{kind === 'missing' ? <Pill tone="risk">Saknar mängd</Pill> : <Pill tone="warn">Antagen, kontrollera</Pill>}</span>
    <div className="v2-walk-head"><b className="v2-walk-title">{r.post}</b>{kind === 'assumed' && <span className="v2-walk-qty">{r.quantity.replace('.', ',')} {r.unit}</span>}</div>
    {r.rule && <p className="v2-muted">{r.rule}</p>}
    {edit && <label className="v2-walk-field"><span>Mängd, {r.unit}</span><input className="v2-input" aria-label={`Mängd för ${r.post}`} type="number" min="0" max="100000000" step="0.000001" placeholder="Ange mängd" value={value} onChange={e => onChange(r.post, { manual_quantity: e.target.value === '' ? null : Number(e.target.value) })} /></label>}
    {kind === 'missing'
      ? <div className="v2-walk-actions">{r.awaiting_confirmation
          ? <Btn variant="primary" onClick={() => onChange(r.post, { quantity_confirmed: true })}>Stämmer</Btn>
          : <><span className="v2-muted"><Icon name="check" /> Räknas in i kalkylen</span><Btn variant="tonal" onClick={() => onChange(r.post, { quantity_confirmed: false })}>Ångra</Btn></>}</div>
      : !edit && <div className="v2-walk-actions"><Btn variant="tonal" onClick={() => setEdit(true)}>Ändra</Btn></div>}
  </Card>;
}
