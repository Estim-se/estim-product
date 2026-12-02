import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Skeleton } from './scope';
import { useServerFn } from '@tanstack/react-start';
import { tenderExportBlock, tenderJobStepLabel, tenderStatus } from '@/lib/tender-analysis';
import { tenderInsightsSchema, type TenderInsights } from '@/lib/tender-insights';
import { calculateTenderCost, type CalculationSettings } from '@/lib/tender-calculation';
import { deadlineText, reviewProgress, tenderDeadline, tenderReviewSteps, tenderReviewTodos, type TenderCost } from '@/lib/tender-review';
import { getTenderInsights } from '@/lib/tender-insights.functions';
import { getTenderQuantities } from '@/lib/tender-quantities.functions';
import { getTenderCalculationMatches, getTenderCalculationSettings } from '@/lib/tender-calculation.functions';
import { listTenderDocuments } from '@/lib/tenders.functions';
import { tenderSize, type Tender, type TenderDocument } from '@/lib/tenders';
import { Card, Page } from './layout';
import { Btn, EmptyState, Pill, Progress } from './controls';
import { Sheet } from './sheet';
import { Icon } from '../icon';
import { useTenderWorkspace, type TenderWorkspace } from '../use-tender-workspace';
import { NewTenderDialog } from '../tender-new-dialog';
import { TenderExport } from '../tender-export';
import { useCardCols } from './card-cols';
import { TenderWatch } from '../tender-watch';
import { TenderCalculationSettings } from '../tender-calculation-settings';
import { TenderCalculation } from '../tender-calculation';
import { TenderQuantitiesSections } from '../tender-quantities';
import { TenderCalcCard, kr } from './tender-calc-card';
import { TenderWalkthrough } from './tender-walkthrough';

export type TenderSearch = { anbud?: string; steg?: number };
const STALE = 60_000;

/** Saved results of one tender, read through the same query keys as the current page so the cache is shared. */
export function useTenderReview(tender: Tender, company: string | undefined, real: boolean, exportBlock?: string | null) {
  const docs = useServerFn(listTenderDocuments), loadInsights = useServerFn(getTenderInsights), loadQuantities = useServerFn(getTenderQuantities);
  const loadSettings = useServerFn(getTenderCalculationSettings), loadMatches = useServerFn(getTenderCalculationMatches);
  const on = real && !!company, id = tender.id;
  const documents = useQuery({ queryKey: ['tender-documents', company, id], queryFn: () => docs({ data: { id } }), enabled: on, staleTime: STALE });
  const insights = useQuery({ queryKey: ['tender-insights', company, id], queryFn: () => loadInsights({ data: { id } }), enabled: on, staleTime: STALE });
  const quantities = useQuery({ queryKey: ['tender-quantities', company, id], queryFn: () => loadQuantities({ data: { id } }), enabled: on, staleTime: STALE });
  const analysed = quantities.data?.status === 'analysed';
  const settings = useQuery({ queryKey: ['tender-calculation-settings', company], queryFn: () => loadSettings(), enabled: on && analysed, staleTime: STALE });
  const matches = useQuery({ queryKey: ['tender-calculation-matches', company, id], queryFn: () => loadMatches({ data: { id } }), enabled: on && analysed, staleTime: STALE });
  return useMemo(() => {
    const parsed = insights.data?.status === 'analysed' ? tenderInsightsSchema.safeParse(insights.data.result) : null;
    const ins: TenderInsights | null = parsed?.success ? parsed.data : null;
    let cost: TenderCost | null = null;
    if (analysed && settings.data && matches.data) {
      try { cost = calculateTenderCost(quantities.data!.result, settings.data, matches.data); } catch { cost = null; }
    }
    const block = exportBlock !== undefined ? exportBlock : tenderExportBlock({ analyzing: tender.status === 'analyzing', tenderStatus: tender.status, insightsStatus: insights.data?.status, quantitiesStatus: quantities.data?.status });
    const steps = tenderReviewSteps({ documents: documents.data ?? [], insights: ins, cost, exportBlock: block });
    return { insights: ins, cost, settings: settings.data as CalculationSettings | undefined, steps, progress: reviewProgress(steps), deadline: tenderDeadline(ins), quantities: analysed ? quantities.data!.result : null, rawInsights: insights.data?.status === 'analysed' ? insights.data.result : null };
  }, [insights.data, quantities.data, settings.data, matches.data, documents.data, exportBlock, tender.status, analysed]);
}

const objectOf = (ins: TenderInsights | null) => {
  const v = ins?.key_data.find(k => k.field === 'Objekt')?.value;
  return v && v !== 'Ej angivet i underlaget' ? v : null;
};

function statusPill(tender: Tender, done: number, total: number) {
  if (tender.status === 'analyzing') return <Pill grey>estim läser</Pill>;
  if (tender.status === 'error') return <Pill tone="risk">Analysen stoppade</Pill>;
  if (tender.status === 'analysed') return done === total ? <Pill grey>Klar att lämna</Pill> : <Pill tone="wait">Att granska</Pill>;
  return <Pill grey>{tenderStatus(tender.status)}</Pill>;
}

function TenderCardV2({ tender, company, real, onOpen }: { tender: Tender; company: string | undefined; real: boolean; onOpen: () => void }) {
  const r = useTenderReview(tender, company, real);
  const desc = objectOf(r.insights);
  return <Card as="article" className="v2-tender-card">
    <button type="button" className="v2-tender-open" onClick={onOpen} aria-label={`Öppna ${tender.name}`}>
      <div className="v2-tender-card-head"><h2 className="truncate">{tender.name}</h2>{statusPill(tender, r.progress.done, r.progress.total)}</div>
      {desc && <p className="v2-tender-desc">{desc}</p>}
      <Progress done={r.progress.done} total={r.progress.total} label={`${tender.name}: ${r.progress.done} av ${r.progress.total} steg`} />
      <div className="v2-tender-row"><span className="v2-muted">{r.progress.done} av {r.progress.total} steg</span>{r.deadline && <b>{deadlineText(r.deadline.days)}</b>}</div>
      <div className="v2-tender-row"><span className="v2-muted">Kalkyl exkl. moms</span>{r.cost ? <b className="v2-tender-total" data-testid="tender-card-total">{kr(r.cost.total)}</b> : <span className="v2-muted">Inte beräknad än</span>}</div>
    </button>
  </Card>;
}

function TenderList({ w, onNavigate }: { w: TenderWorkspace; onNavigate: (s: TenderSearch) => void }) {
  const { cols, button: colsButton } = useCardCols('estim.anbud.cols', w.rows.length);
  const newBtn = <Btn variant="primary" className="v2-new-quote" icon="plus" onClick={() => w.setDialogOpen(true)}>Nytt anbud</Btn>;
  return <Page title="Anbud" actions={newBtn}>
    <NewTenderDialog w={w} />
    <div className="v2-quote-toolbar"><div role="tablist" aria-label="Anbud" className="v2-tabs">
      <button type="button" role="tab" aria-selected={w.tab !== 'watch'} className="v2-tab" onClick={() => w.setTab('tenders')}>Pågående <span className="v2-tab-n">{w.rows.length}</span></button>
      {w.watchEnabled && <button type="button" role="tab" aria-selected={w.tab === 'watch'} className="v2-tab" onClick={() => w.setTab('watch')}>Bevakning</button>}
    </div>{w.tab !== 'watch' && w.rows.length > 0 && colsButton}</div>
    {w.tab === 'watch' && w.watchEnabled ? <TenderWatch v2 company={w.company} onStart={w.startFromWatch} />
      : w.tenders.isError ? <Card><p role="alert">Anbuden kunde inte hämtas.</p><Btn onClick={() => void w.tenders.refetch()}>Försök igen</Btn></Card>
      : w.real && w.tenders.isPending ? <Skeleton label="Hämtar anbud…" />
      : w.rows.length ? <div className="v2-tender-grid" data-cols={cols}>{w.rows.map(t => <TenderCardV2 key={t.id} tender={t} company={w.company} real={w.real} onOpen={() => onNavigate({ anbud: t.id })} />)}</div>
      : <Card><EmptyState title="Inga anbud ännu" text="Ladda upp förfrågningsunderlaget så läser estim det åt dig." action={<Btn variant="primary" icon="plus" onClick={() => w.setDialogOpen(true)}>Nytt anbud</Btn>} /></Card>}
    {!w.show && w.message && <p role="status" className="v2-muted">{w.message}</p>}
  </Page>;
}

type View = 'overview' | 'calc' | 'files' | 'settings';

function TenderDetail({ w, tender, steg, onNavigate }: { w: TenderWorkspace; tender: Tender; steg?: number | undefined; onNavigate: (s: TenderSearch) => void }) {
  const [view, setView] = useState<View>('overview');
  const [more, setMore] = useState(false);
  useEffect(() => { setView('overview'); }, [tender.id]);
  const r = useTenderReview(tender, w.company, w.real, w.exportBlock);
  const current = steg && steg >= 1 && steg <= 5 ? steg : r.progress.next?.nr;
  const desc = objectOf(r.insights);
  const todos = tenderReviewTodos(r.insights, r.cost);
  const busy = w.analyzing || w.documents.isFetching;
  const status = w.currentTender?.status ?? tender.status;
  const run = (fn: () => void) => { setMore(false); fn(); };
  if (steg) return <TenderWalkthrough w={w} tender={tender} steg={steg} insights={r.insights} quantities={r.quantities} onNavigate={onNavigate} onOpenSettings={() => setView('settings')} />;
  const back = <Btn variant="link" icon="back" onClick={() => view === 'overview' ? onNavigate({}) : setView('overview')}>{view === 'overview' ? 'Alla anbud' : 'Översikt'}</Btn>;

  return <div className="v2-page v2-detail">
    <div className="v2-back">{back}</div>
    <header className="v2-band">
      <div className="min-w-0"><h1 className="truncate">{tender.name}</h1>
        <p className="v2-band-sub">{desc && <span className="truncate">{desc}</span>}{r.deadline && <span className="v2-band-pill">Lämnas {r.deadline.label}, {deadlineText(r.deadline.days).replace('Lämnas ', '').toLowerCase()}</span>}</p></div>
      <div className="v2-band-actions">
        <Btn variant="dark" onClick={() => setView('files')}>Underlag</Btn>
        {w.real && (w.exportBlock ? <Btn variant="light" disabled title={w.exportBlock}>Exportera</Btn> : <span className="v2-export"><TenderExport key={`${w.company}-${tender.id}`} id={tender.id} name={tender.name} insights={w.insights.data?.status === 'analysed' ? w.insights.data.result : null} quantities={w.quantities.data?.status === 'analysed' ? w.quantities.data.result : null} documents={w.fileRows} /></span>)}
        <Btn variant="dark" icon="more" aria-label="Mer" onClick={() => setMore(true)} />
      </div>
    </header>
    {w.analysisProgress && <p role="status" className="v2-note">{w.analysisProgress} Analysen körs på servern. Du kan stänga eller ladda om sidan.</p>}
    {w.currentTender?.error && !w.analyzing && <p role="alert" className="v2-note v2-note-risk">{w.job.data?.status === 'error' && w.job.data.failed_step ? `${tenderJobStepLabel(w.job.data.failed_step)} misslyckades: ` : ''}{w.currentTender.error}</p>}
    {w.message && <p role="status" className="v2-note">{w.message}</p>}

    {view === 'files' ? <Card><h2 className="v2-card-title">Underlag</h2><div className="v2-tiles">
      {w.fileRows.length ? w.fileRows.map(d => <FileTile key={d.id} d={d} w={w} />) : <p className="v2-muted">Inga filer sparade.</p>}
    </div></Card>
    : view === 'settings' ? <Card><TenderCalculationSettings company={w.company} real={w.real} /></Card>
    : view === 'calc' ? <Card className="v2-legacy-calc">{w.quantities.data?.status === 'analysed' && !w.analyzing
        ? <TenderQuantitiesSections part="calc" result={w.quantities.data.result} documents={w.fileRows} calculation={w.real ? <TenderCalculation id={tender.id} company={w.company} quantities={w.quantities.data.result} documents={w.fileRows} /> : null} />
        : <p className="v2-muted">Kalkylen är inte beräknad än.</p>}</Card>
    : <div className="v2-detail-grid">
      <div className="v2-detail-main">
        <Card aria-labelledby="v2-review">
          <h2 id="v2-review" className="v2-card-title">Gå igenom anbudet</h2>
          <p className="v2-muted">{r.progress.done} av {r.progress.total} steg klara. Kontrollera ett steg i taget och ändra det som inte stämmer.</p>
          {r.progress.next && <Btn variant="primary" className="mt-4" onClick={() => onNavigate({ anbud: tender.id, steg: r.progress.next!.nr })}>Fortsätt med {r.progress.next.label}<Icon name="chev" /></Btn>}
          <ol className="v2-steps" aria-label="Steg">
            {r.steps.map(s => <li key={s.key}><button type="button" className="v2-step" data-current={s.nr === current} data-done={s.done} aria-current={s.nr === current ? 'step' : undefined} onClick={() => onNavigate({ anbud: tender.id, steg: s.nr })}>
              <span className="v2-step-mark" aria-hidden="true">{s.done ? <Icon name="check" /> : s.nr}</span>
              <b>{s.label}</b><span className="v2-step-detail">{s.detail}</span><span className="sr-only">{s.done ? 'klart' : 'kvar'}</span>
            </button></li>)}
          </ol>
        </Card>
        {todos.length > 0 && <section aria-labelledby="v2-todo"><h2 id="v2-todo" className="v2-sec-title">Att se över</h2><div className="v2-todo-grid">
          {todos.map((t, i) => <Card as="article" key={`${t.kind}-${i}`} className="v2-todo"><button type="button" className="v2-todo-link" onClick={() => onNavigate({ anbud: tender.id, steg: t.kind === 'mangd' ? 2 : t.kind === 'pris' ? 3 : 4 })}>
            {t.kind === 'risk' ? <Pill tone="risk">Hög risk</Pill> : t.kind === 'mangd' ? <Pill tone="warn">Saknar mängd</Pill> : t.kind === 'pris' ? <Pill tone="warn">Saknar pris</Pill> : <Pill grey>Fråga</Pill>}
            <b>{t.title}</b><span className="v2-muted">{t.detail}</span>
          </button></Card>)}
        </div></section>}
      </div>
      <TenderCalcCard cost={r.cost} settings={r.settings} onOpen={() => setView('calc')} empty={w.real && (r.insights
            ? <Btn variant="primary" className="w-full" disabled={busy} onClick={() => void w.analyze(false, true)}>Räkna om mängder och kalkyl</Btn>
            : <Btn variant="primary" className="w-full" disabled={busy || !w.fileRows.length || status === 'uploading'} onClick={() => void w.analyze()}>{w.analyzing ? 'Analyserar…' : 'Analysera'}</Btn>)} />
    </div>}

    <Sheet open={more} onOpenChange={setMore} title="Mer">
      <div className="v2-more">
        {w.real && <Btn disabled={busy || !w.fileRows.length || status === 'uploading'} onClick={() => run(() => void w.analyze())}>{w.analyzing ? 'Analyserar…' : status === 'analysed' || status === 'error' || status === 'analyzing' ? 'Analysera igen' : 'Analysera'}</Btn>}
        {w.real && w.job.data?.status === 'error' && !w.analyzing && <Btn disabled={w.documents.isFetching} onClick={() => run(() => void w.analyze(true))}>Fortsätt analysen</Btn>}
        {w.real && w.insights.data?.status === 'analysed' && <Btn disabled={busy} onClick={() => run(() => void w.analyze(false, true))}>Räkna om mängder och kalkyl</Btn>}
        {w.real && w.insights.data?.result && <Btn disabled={busy} onClick={() => run(() => void w.analyze(false, false, true))}>Kör om risker och frågor</Btn>}
        {w.real && <Btn disabled={busy || !w.fileRows.length} onClick={() => run(() => { if (window.confirm('Är du säker? Sparade läsresultat ersätts med en ny läsning.')) void w.analyze(false, false, false, true); })}>Läs om underlaget</Btn>}
        <Btn onClick={() => run(() => setView('settings'))}>Kalkylinställningar</Btn>
        <Btn variant="dark" disabled={w.analyzing} onClick={() => run(() => void w.removeTender())}>Ta bort anbud</Btn>
      </div>
    </Sheet>
  </div>;
}

function FileTile({ d, w }: { d: TenderDocument; w: TenderWorkspace }) {
  return <div className="v2-tile v2-file">
    <button type="button" className="v2-file-open" onClick={() => void w.open(d)}>
      <b className="truncate">{d.file_name}</b>
      <span className="v2-muted">{d.file_type.toUpperCase()} · {tenderSize(d.size)}{d.page_count ? ` · ${d.page_count} sidor` : ''}{d.doc_type ? ` · ${d.doc_type}` : ''}</span>
      {d.error && <span className="v2-risk-text">{d.error}</span>}
    </button>
    <Btn disabled={w.analyzing} aria-label={`Ta bort ${d.file_name}`} onClick={() => void w.removeFile(d)}>Ta bort</Btn>
  </div>;
}

/** New Anbud pages (flag VITE_NEW_UI): a card list, and a page per tender selected through ?anbud=. */
export function TendersPageV2({ anbud, steg, onNavigate }: TenderSearch & { onNavigate: (s: TenderSearch) => void }) {
  const w = useTenderWorkspace();
  const { rows, selected, setSelected, tenders, real } = w;
  // The URL decides which tender is open.
  useEffect(() => {
    if (!anbud) { if (selected) setSelected(null); return; }
    const row = rows.find(t => t.id === anbud);
    if (row && selected?.id !== anbud) setSelected(row);
    else if (!row && (!real || tenders.isSuccess) && !tenders.isFetching) onNavigate({});
  }, [anbud, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // A newly saved tender opens its own page.
  useEffect(() => { if (selected && selected.id !== anbud) onNavigate({ anbud: selected.id }); }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const tender = anbud ? rows.find(t => t.id === anbud) : undefined;
  if (anbud && tender && selected?.id === tender.id) return <TenderDetail w={w} tender={tender} steg={steg} onNavigate={onNavigate} />;
  if (anbud && real && !tenders.isSuccess) return <div className="v2-page"><Skeleton label="Hämtar anbud…" /></div>;
  return <TenderList w={w} onNavigate={onNavigate} />;
}
