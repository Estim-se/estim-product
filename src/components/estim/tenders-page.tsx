import { FileText, FolderOpen, Plus, ScanText, Trash2, Download, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { tenderSize } from '@/lib/tenders';
import { tenderJobStepLabel, tenderStatus } from '@/lib/tender-analysis';
import { TopHeader } from './top-header';
import { TenderInsightsSections } from './tender-insights';
import { TenderQuantitiesSections } from './tender-quantities';
import { TenderCalculationSettings } from './tender-calculation-settings';
import { TenderCalculation, TenderCostOverview } from './tender-calculation';
import { TenderExport } from './tender-export';
import { TenderWatch } from './tender-watch';
import { useTenderWorkspace } from './use-tender-workspace';
import { NewTenderDialog } from './tender-new-dialog';

export function TendersPage() {
  const w = useTenderWorkspace();
  const { real, company, tab, setTab, watchEnabled, startFromWatch, detailTab, setDetailTab, listQuery, setListQuery, selected, setSelected, show, message, tenders, documents, insights, quantities, counts, todos, job, analyzing, analysisProgress, rows, visibleRows, fileRows, currentTender, exportBlock, analyze, removeFile, removeTender, open } = w;
  return <>
    <TopHeader title="Anbud" />
    <div role="tablist" aria-label="Anbud" className="row wrap border-b border-border pb-3"><Button role="tab" aria-selected={tab==='tenders'} variant="prototype" className={`btn btn-sm ${tab==='tenders'?'btn-primary':'btn-ghost'}`} disabled={analyzing} onClick={()=>setTab('tenders')}>Alla anbud</Button><Button role="tab" aria-selected={tab==='settings'} variant="prototype" className={`btn btn-sm ${tab==='settings'?'btn-primary':'btn-ghost'}`} disabled={analyzing} onClick={()=>setTab('settings')}>Kalkylinställningar</Button>{watchEnabled && <Button role="tab" aria-selected={tab==='watch'} variant="prototype" className={`btn btn-sm ${tab==='watch'?'btn-primary':'btn-ghost'}`} disabled={analyzing} onClick={()=>setTab('watch')}>Hittade anbud</Button>}</div>
    {tab==='watch'&&watchEnabled?<TenderWatch company={company} onStart={startFromWatch}/>:tab==='settings'?<TenderCalculationSettings company={company} real={real}/>:<>
    <div className="tender-workspace">
    <aside className="tender-aside" aria-label="Anbudslista">
    <div className="row between tender-toolbar"><span className="small muted">{rows.length} anbud</span>
      <NewTenderDialog w={w} trigger={<Button variant="prototype" className="btn btn-primary"><Plus size={16} />Nytt anbud</Button>} />
    </div>
    <input className="input mt12" type="search" aria-label="Sök anbud" placeholder="Sök anbud…" value={listQuery} onChange={e => setListQuery(e.target.value)} />
    {tenders.isFetching && real ? <p className="muted mt24">Hämtar anbud…</p> : visibleRows.length ? <div className="tender-list mt12">{visibleRows.map(t => <div key={t.id} className="row tender-file-item"><Button variant="prototype" className={`tender-list-row${selected?.id===t.id?' on':''}`} onClick={() => setSelected(t)}><FolderOpen size={24} /><span className="grow"><b>{t.name}</b><span className="small muted">{new Date(t.created_at).toLocaleDateString('sv-SE')}</span></span><span className="chip">{tenderStatus(t.status)}</span></Button><Button variant="prototype" className="btn btn-ghost btn-sm" aria-label={`Ta bort ${t.name}`} onClick={() => void removeTender(t)}><Trash2 size={16} />Ta bort</Button></div>)}</div> : <p className="small muted mt12">{rows.length ? 'Inga träffar.' : 'Inga anbud ännu.'}</p>}
    </aside>
    <div className="tender-main">
    {!show && message && <p role="status" className="small mt12">{message}</p>}
    {(tenders.isError || documents.isError) && <div role="alert" className="row mt16"><span>Anbuden kunde inte hämtas.</span><Button variant="prototype" className="btn btn-ghost btn-sm" onClick={() => { void tenders.refetch(); void documents.refetch(); }}>Försök igen</Button></div>}
    {selected ? <section className="tender-detail"><div className="row between wrap tender-hero"><div className="grow"><p className="small muted">Anbud › {selected.name}</p><h2>{selected.name}</h2><span className="row wrap small"><span className="chip">{tenderStatus(currentTender?.status ?? selected.status)}</span><span className="muted">{fileRows.length} filer</span></span></div><Button variant="prototype" className="btn btn-primary" disabled={!real || analyzing || !fileRows.length || documents.isFetching || currentTender?.status === 'uploading'} onClick={() => void analyze()}><ScanText size={16} />{analyzing ? 'Analyserar…' : currentTender?.status === 'analysed' || currentTender?.status === 'error' || currentTender?.status === 'analyzing' ? 'Analysera igen' : 'Analysera'}</Button>{job.data?.status === 'error' && !analyzing && <Button variant="prototype" className="btn btn-primary" disabled={!real || documents.isFetching} onClick={() => void analyze(true)}><ScanText size={16} />Fortsätt analysen</Button>}{real && (exportBlock ? <Button variant="prototype" className="btn btn-ghost" disabled title={exportBlock}><Download size={16} />Exportera</Button> : <TenderExport key={`${company}-${selected.id}`} id={selected.id} name={selected.name} insights={insights.data?.status === 'analysed' ? insights.data.result : null} quantities={quantities.data?.status === 'analysed' ? quantities.data.result : null} documents={fileRows}/>)}
      <details className="tender-more"><summary className="btn btn-ghost" aria-label="Fler åtgärder"><MoreHorizontal size={16} />Mer</summary><div className="tender-more-menu">
      {real && insights.data?.status==='analysed' && <Button variant="prototype" className="btn btn-ghost" disabled={analyzing||documents.isFetching} onClick={()=>void analyze(false,true)}><ScanText size={16}/>Räkna om mängder och kalkyl</Button>}
      {real && insights.data?.result && <Button variant="prototype" className="btn btn-ghost" disabled={analyzing||documents.isFetching} onClick={()=>void analyze(false,false,true)}><ScanText size={16}/>Kör om risker och frågor</Button>}
      {real && <Button variant="prototype" className="btn btn-ghost" disabled={analyzing||documents.isFetching||!fileRows.length} onClick={()=>{if(window.confirm('Är du säker? Sparade läsresultat ersätts med en ny läsning.'))void analyze(false,false,false,true);}}><ScanText size={16}/>Läs om underlaget</Button>}
      <Button variant="prototype" className="btn btn-ghost" disabled={analyzing} onClick={() => void removeTender()}><Trash2 size={16} />Ta bort anbud</Button>
      </div></details></div>
      {real && exportBlock && <p id="tender-export-block" className="small muted mt8">{exportBlock}</p>}
      {analysisProgress && <p role="status" className="small mt16">{analysisProgress}</p>}
      {currentTender?.error && !analyzing && <p role="alert" className="small mt16">{job.data?.status === 'error' && job.data.failed_step ? `${tenderJobStepLabel(job.data.failed_step)} misslyckades: ` : ''}{currentTender.error}{job.data?.status === 'error' ? ' Klicka på Fortsätt analysen för att fortsätta från det steget; klara steg körs inte om.' : ''}</p>}
      {analyzing && <p className="small muted mt16">Analysen körs på servern. Du kan stänga eller ladda om sidan.</p>}
      <div className="tender-body mt24">
      <nav aria-label="Anbudsdelar" className="tender-subnav">{([['overview','Översikt',0],['calc','Kalkyl',counts.items],['apartments','Lägenheter',counts.assumptions],['risks','Risker',counts.risks],['questions','Frågor',counts.questions],['files','Underlag',fileRows.length]] as const).map(([k,l,n])=><button key={k} type="button" aria-current={detailTab===k?'page':undefined} className={`tender-subnav-item${detailTab===k?' on':''}`} onClick={()=>setDetailTab(k)}><span>{l}</span>{n>0&&<span className={k==='risks'?'tender-tab-count':'tender-subnav-count'}>{n}</span>}</button>)}</nav>
      <div className="tender-content">
      {detailTab==='overview'&&<div className="tender-panel">
        <section className="tender-todo" aria-labelledby="tender-todo"><h2 id="tender-todo">Att göra</h2>{todos.length ? <ul>{todos.map(t=><li key={t.label}><button type="button" className="tender-todo-item" onClick={()=>setDetailTab(t.tab)}><span className={`tender-dot ${t.tone}`}/><span className="grow">{t.label}</span><span className="small muted">Visa →</span></button></li>)}</ul> : <p className="small muted mt8">Inget att åtgärda just nu.</p>}</section>
        <div className="tender-kpis mt16">{([['Filer',fileRows.length,'files'],['Mängdposter',counts.items,'calc'],['Risker',counts.risks,'risks'],['Frågor',counts.questions,'questions']] as const).map(([l,v,t])=><button type="button" key={l} className="tender-kpi" onClick={()=>setDetailTab(t)}><span className="small muted">{l}</span><b>{v}</b></button>)}</div>
        {real && quantities.data?.status === 'analysed' && <TenderCostOverview id={selected.id} company={company} quantities={quantities.data.result} onOpen={()=>setDetailTab('calc')}/>}
        {insights.data?.result && <TenderInsightsSections part="key" result={insights.data.result} documents={fileRows} />}
        {insights.isError && <p role="alert" className="small mt16">Anbudsanalysen kunde inte hämtas.</p>}
      </div>}
      {detailTab==='files'&&<div className="tender-panel">
        <h2>Underlag</h2>
      {documents.isFetching && real && !documents.data ? <p className="muted mt16">Hämtar filer…</p> : <div className="tender-file-list mt16">{fileRows.map(d => <div key={d.id} className="row tender-file-item"><Button variant="prototype" className="tender-file-row" onClick={() => void open(d)}><FileText size={22} /><span className="grow"><span className="row wrap"><b>{d.file_name}</b>{d.doc_type && <span className="chip tender-type">{d.doc_type}</span>}</span>{d.summary && <span className="small tender-summary">{d.summary}</span>}<span className="muted small">{d.file_type.toUpperCase()} · {tenderSize(d.size)}{d.page_count ? ` · ${d.page_count} sidor` : ''}{d.analysis_status === 'analyzing' ? ' · Analyserar…' : ''}</span>{d.error && <span className="small tender-error">{d.error}</span>}</span><FolderOpen size={18} /></Button><Button variant="prototype" className="btn btn-ghost btn-sm" disabled={analyzing} aria-label={`Ta bort ${d.file_name}`} onClick={() => void removeFile(d)}><Trash2 size={16} />Ta bort</Button></div>)}</div>}
      {!fileRows.length && !documents.isFetching && <p className="muted mt16">Inga filer sparade.</p>}
      </div>}
      {detailTab==='calc'&&<div className="tender-panel">
      {quantities.isError && <p role="alert" className="small mt16">Mängderna kunde inte hämtas.</p>}
      {quantities.data?.status === 'error' && !analyzing && <p role="alert" className="small mt16">{quantities.data.error}</p>}
      {quantities.data?.status === 'analysed' && !analyzing && <TenderQuantitiesSections part="calc" result={quantities.data.result} documents={fileRows} calculation={real?<TenderCalculation id={selected.id} company={company} quantities={quantities.data.result} documents={fileRows}/>:null} />}
      </div>}
      {detailTab==='apartments'&&<div className="tender-panel">
      {quantities.isError && <p role="alert" className="small mt16">Mängderna kunde inte hämtas.</p>}
      {quantities.data?.status === 'error' && !analyzing && <p role="alert" className="small mt16">{quantities.data.error}</p>}
      {quantities.data?.status === 'analysed' && !analyzing && <TenderQuantitiesSections part="assumptions" result={quantities.data.result} documents={fileRows} calculation={real?<TenderCalculation id={selected.id} company={company} quantities={quantities.data.result} documents={fileRows}/>:null} />}
      </div>}
      {detailTab==='risks'&&<div className="tender-panel">
        {insights.isError && <p role="alert" className="small mt16">Anbudsanalysen kunde inte hämtas.</p>}
        {insights.data?.result && <TenderInsightsSections part="risks" result={insights.data.result} documents={fileRows} />}
      </div>}
      {detailTab==='questions'&&<div className="tender-panel">
        {insights.isError && <p role="alert" className="small mt16">Anbudsanalysen kunde inte hämtas.</p>}
        {insights.data?.result && <TenderInsightsSections part="questions" result={insights.data.result} documents={fileRows} />}
      </div>}
      </div></div>
    </section> : <div className="tender-empty"><FolderOpen size={40} /><h2>{rows.length ? 'Välj ett anbud' : 'Inga anbud ännu'}</h2></div>}
    </div></div>
    </>}
  </>;
}