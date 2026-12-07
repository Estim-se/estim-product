import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useServerFn } from '@tanstack/react-start';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { cancelTenderUpload, completeTender, createTender, listTenderDocuments, listTenders, openTenderDocument } from '@/lib/tenders.functions';
import { prepareTenderFiles, tenderPath, tenderMime, type Tender, type TenderDocument } from '@/lib/tenders';
import { tenderExportBlock, tenderJobProgress } from '@/lib/tender-analysis';
import { getTenderJob, nudgeTenderJob, startTenderJob, recalculateTenderJob, rerunTenderRisks, rereadTenderJob } from '@/lib/tender-job.functions';
import { useWorkspace } from './workspace-context';
import { getTenderInsights } from '@/lib/tender-insights.functions';
import { getTenderQuantities } from '@/lib/tender-quantities.functions';
import { useTenderWatchEnabled } from './tender-watch';
import { updateTenderWatchHit, type TenderWatchHitRow } from '@/lib/tender-watch.functions';

/** Queries, polling and actions of the Anbud page, shared by the current page and the new look (VITE_NEW_UI). */
export function useTenderWorkspace() {
  const ws = useWorkspace();
  const real = ws.mode === 'real';
  const company = ws.data?.company?.id;
  const queryClient = useQueryClient();
  const list = useServerFn(listTenders), docs = useServerFn(listTenderDocuments);
  const create = useServerFn(createTender), complete = useServerFn(completeTender), cancel = useServerFn(cancelTenderUpload), openFile = useServerFn(openTenderDocument);
  const recalculateJob = useServerFn(recalculateTenderJob);
  const rerunRisks = useServerFn(rerunTenderRisks);
  const reread = useServerFn(rereadTenderJob);
  const startJob = useServerFn(startTenderJob), loadJob = useServerFn(getTenderJob), nudgeJob = useServerFn(nudgeTenderJob);
  const loadInsights = useServerFn(getTenderInsights);
  const loadQuantities = useServerFn(getTenderQuantities);
  const [tab, setTab] = useState<'tenders' | 'settings' | 'watch'>('tenders');
  // Anbudsbevakning (flag ANBUD_BEVAKNING): a found tender opens the "Nytt anbud" dialog with its name filled in.
  const watchEnabled = useTenderWatchEnabled(company, real).enabled;
  const linkWatchHit = useServerFn(updateTenderWatchHit);
  // Tabs inside an opened tender; presentation only, data and actions are unchanged.
  const [detailTab, setDetailTab] = useState<'overview' | 'calc' | 'apartments' | 'risks' | 'questions' | 'files'>('overview');
  const [listQuery, setListQuery] = useState('');
  const [watchHit, setWatchHit] = useState<TenderWatchHitRow | null>(null);
  function startFromWatch(hit: TenderWatchHitRow) { setTab('tenders'); setSelected(null); setMessage(''); setFiles([]); setName(hit.title.slice(0, 160)); setWatchHit(hit); setShow(true); }
  const [starting, setStarting] = useState(false);
  const [selected, setSelected] = useState<Tender | null>(null);
  const [show, setShow] = useState(false), [name, setName] = useState('');
  const [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const [localTenders, setLocalTenders] = useState<Tender[]>([]);
  const [localDocuments, setLocalDocuments] = useState<(TenderDocument & { blob: Blob })[]>([]);
  useEffect(() => { setSelected(null); setMessage(''); }, [company, real]);
  const tenders = useQuery({ queryKey: ['tenders', company], queryFn: () => list(), enabled: real && !!company });
  const documents = useQuery({ queryKey: ['tender-documents', company, selected?.id], queryFn: () => selected ? docs({ data: { id: selected.id } }) : Promise.resolve([]), enabled: real && !!company && !!selected });
  const insights = useQuery({ queryKey: ['tender-insights', company, selected?.id], queryFn: () => selected ? loadInsights({ data: { id: selected.id } }) : Promise.resolve(null), enabled: real && !!company && !!selected });
  const quantities = useQuery({ queryKey: ['tender-quantities', company, selected?.id], queryFn: () => selected ? loadQuantities({ data: { id: selected.id } }) : Promise.resolve(null), enabled: real && !!company && !!selected });
  const counts = (() => {
    const ins = (insights.data?.result ?? {}) as { risks?: unknown[]; questions?: unknown[] };
    const qty = (quantities.data?.status === 'analysed' ? quantities.data.result : {}) as { items?: unknown[]; assumptions?: unknown[] };
    const risks = Array.isArray(ins.risks) ? ins.risks as { severity?: string }[] : [];
    return { risks: risks.length, high: risks.filter(r => r.severity === 'Hög').length, questions: Array.isArray(ins.questions) ? ins.questions.length : 0, items: Array.isArray(qty.items) ? qty.items.length : 0, assumptions: Array.isArray(qty.assumptions) ? qty.assumptions.length : 0 };
  })();
  const todos = ([
    counts.high ? { label: `${counts.high} risker med hög allvarlighet`, tab: 'risks' as const, tone: 'high' } : null,
    counts.questions ? { label: `${counts.questions} frågor till beställaren`, tab: 'questions' as const, tone: 'mid' } : null,
    counts.assumptions ? { label: `${counts.assumptions} antaganden att kontrollera`, tab: 'apartments' as const, tone: 'mid' } : null,
  ]).filter((t): t is NonNullable<typeof t> => !!t);
  useEffect(() => { setDetailTab('overview'); }, [selected?.id]);
  const job = useQuery({ queryKey: ['tender-job', company, selected?.id], queryFn: () => selected ? loadJob({ data: { id: selected.id } }) : Promise.resolve(null), enabled: real && !!company && !!selected,
    refetchInterval: q => q.state.data?.status === 'running' ? 4000 : false });
  const analyzing = starting || job.data?.status === 'running';
  const analysisProgress = job.data?.status === 'running' ? tenderJobProgress(job.data.plan, job.data.steps) || 'Analysen startar…' : '';
  const jobSignature = job.data ? `${job.data.status}:${JSON.stringify(job.data.steps)}` : '';
  const lastSignature = useRef('');
  useEffect(() => {
    // Refresh saved step results as soon as a step finishes, and wake a stalled job.
    if (!selected || !job.data || !jobSignature) return;
    if (lastSignature.current && lastSignature.current !== jobSignature) {
      const tid = selected.id;
      for (const key of ['tenders', 'tender-documents', 'tender-insights', 'tender-quantities', 'tender-calculation-matches']) void queryClient.invalidateQueries({ queryKey: key === 'tenders' ? [key, company] : [key, company, tid] });
    }
    lastSignature.current = jobSignature;
    if (job.data.status === 'running') void nudgeJob({ data: { id: selected.id } }).catch(() => undefined);
  }, [jobSignature, job.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = real ? tenders.data ?? [] : localTenders;
  const visibleRows = rows.filter(t => t.name.toLowerCase().includes(listQuery.trim().toLowerCase()));
  const fileRows: TenderDocument[] = real ? documents.data ?? [] : localDocuments.filter(d => d.tender_id === selected?.id);

  const currentTender = rows.find(t => t.id === selected?.id) ?? selected;
  const exportBlock = documents.isFetching || insights.isPending || quantities.isPending || documents.isError || insights.isError || quantities.isError
    ? 'Exporten blir tillgänglig när analysen har hämtats.'
    : tenderExportBlock({ analyzing, tenderStatus: currentTender?.status, insightsStatus: insights.data?.status, quantitiesStatus: quantities.data?.status });
  // The analysis runs as a server-side job; the page only polls its status and shows progress.
  async function analyze(resume = false, recalculate = false, risksOnly = false, readAgain = false) {
    if (!selected || !real || analyzing || !fileRows.length) return;
    const tid = selected.id;
    setStarting(true); setMessage('');
    try {
      if(readAgain) await reread({data:{id:tid}});
      else if(risksOnly) await rerunRisks({data:{id:tid}});
      else if(recalculate) await recalculateJob({data:{id:tid}});
      else await startJob({ data: { id: tid, resume } });
      await queryClient.invalidateQueries({ queryKey: ['tender-job', company, tid] });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Analysen kunde inte startas. Försök igen.');
    } finally {
      setStarting(false);
      await queryClient.invalidateQueries({ queryKey: ['tenders', company] });
      await queryClient.invalidateQueries({ queryKey: ['tender-documents', company, tid] });
      await queryClient.invalidateQueries({ queryKey: ['tender-insights', company, tid] });
      await queryClient.invalidateQueries({ queryKey: ['tender-quantities', company, tid] });
    }
  }
  async function removeFile(d: TenderDocument) {
    if (analyzing || !window.confirm('Är du säker?')) return;
    setMessage('');
    if (!real) { setLocalDocuments(old => old.filter(x => x.id !== d.id)); return; }
    try {
      const st = await supabase.storage.from('tender-documents').remove([d.path]);
      if (st.error) throw st.error;
      const r = await supabase.from('tender_documents').delete().eq('id', d.id);
      if (r.error) throw r.error;
    } catch { setMessage('Filen kunde inte tas bort. Försök igen.'); }
    await queryClient.invalidateQueries({ queryKey: ['tender-documents', company, d.tender_id] });
    await queryClient.invalidateQueries({ queryKey: ['tender-insights', company, d.tender_id] });
    await queryClient.invalidateQueries({ queryKey: ['tender-quantities', company, d.tender_id] });
    await queryClient.invalidateQueries({ queryKey: ['tender-calculation-matches', company, d.tender_id] });
  }
  async function removeTender(t: Tender | null = selected) {
    if (!t || analyzing || !window.confirm('Är du säker?')) return;
    const tid = t.id;
    setMessage('');
    if (!real) { setLocalDocuments(old => old.filter(x => x.tender_id !== tid)); setLocalTenders(old => old.filter(t => t.id !== tid)); setSelected(s => s?.id === tid ? null : s); return; }
    try {
      const paths = (await supabase.from('tender_documents').select('path').eq('tender_id', tid)).data?.map(x => x.path) ?? [];
      if (paths.length) { const st = await supabase.storage.from('tender-documents').remove(paths); if (st.error) throw st.error; }
      const r = await supabase.from('tenders').delete().eq('id', tid);
      if (r.error) throw r.error;
      setSelected(s => s?.id === tid ? null : s);
    } catch { setMessage('Anbudet kunde inte tas bort. Försök igen.'); }
    await queryClient.invalidateQueries({ queryKey: ['tenders', company] });
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !files.length || busy) return;
    setBusy(true); setMessage(''); setProgress('Packar upp och kontrollerar filer…');
    let tenderId: string | null = null;
    const uploaded: string[] = [];
    try {
      const prepared = await prepareTenderFiles(files);
      if (!real) {
        const id = crypto.randomUUID();
        const tender = { id, name: name.trim(), status: 'ready', created_at: new Date().toISOString() };
        setLocalTenders(old => [tender, ...old]);
        setLocalDocuments(old => [...old, ...prepared.map(f => ({ id: crypto.randomUUID(), tender_id: id, file_name: f.name, file_type: f.type, size: f.size, path: '', blob: f.blob }))]);
        setSelected(tender);
      } else {
        const tender = await create({ data: { name: name.trim() } }); tenderId = tender.id;
        const metadata = [];
        for (const [index, f] of prepared.entries()) {
          setProgress(`Laddar upp fil ${index + 1} av ${prepared.length}…`);
          const path = tenderPath(tender.company_id, tender.id, crypto.randomUUID(), f.name);
          const r = await supabase.storage.from('tender-documents').upload(path, f.blob, { contentType: tenderMime[f.type], upsert: false });
          if (r.error) throw new Error('En fil kunde inte laddas upp. Försök igen.');
          uploaded.push(path);
          metadata.push({ file_name: f.name, file_type: f.type, size: f.size, path });
        }
        await complete({ data: { id: tender.id, files: metadata } });
        tenderId = null;
        if (watchHit) { await linkWatchHit({ data: { id: watchHit.id, status: 'analys', tender_id: tender.id } }).catch(() => undefined); setWatchHit(null); void queryClient.invalidateQueries({ queryKey: ['tender-watch', company] }); }
        await queryClient.invalidateQueries({ queryKey: ['tenders', company] });
        setSelected({ id: tender.id, name: name.trim(), status: 'ready', created_at: new Date().toISOString() });
      }
      setShow(false); setName(''); setFiles([]); setMessage('Anbudet är sparat.');
    } catch (error) {
      let cleanupFailed = false;
      if (tenderId) {
        if (uploaded.length) { const r = await supabase.storage.from('tender-documents').remove(uploaded); cleanupFailed = !!r.error; }
        if (!cleanupFailed) { try { await cancel({ data: { id: tenderId } }); } catch { cleanupFailed = true; } }
        await queryClient.invalidateQueries({ queryKey: ['tenders', company] });
      }
      setMessage(cleanupFailed ? 'Uppladdningen avbröts. Vissa filer finns kvar i det ofullständiga anbudet.' : error instanceof Error ? error.message : 'Anbudet kunde inte sparas. Försök igen.');
    } finally { setBusy(false); setProgress(''); }
  }
  async function open(d: TenderDocument, page?: number) {
    const hash = page ? `#page=${page}` : '';
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      if (real) { const r = await openFile({ data: { id: d.id } }); if (tab) tab.location.href = r.url + hash; }
      else {
        const local = localDocuments.find(f => f.id === d.id);
        if (!local) throw new Error('Filen kunde inte öppnas.');
        const url = URL.createObjectURL(local.blob);
        if (tab) tab.location.href = url + hash;
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
      if (!tab) setMessage('Tillåt nya flikar för att öppna filen.');
    } catch { tab?.close(); setMessage('Filen kunde inte öppnas. Försök igen.'); }
  }
  /** Opens or closes "Nytt anbud" exactly as the dialog trigger does. */
  function setDialogOpen(v: boolean) { if (!busy) { setShow(v); setMessage(''); if (v) { setName(''); setFiles([]); } else setWatchHit(null); } }
  return { ws, real, company, queryClient, tab, setTab, watchEnabled, startFromWatch, detailTab, setDetailTab, listQuery, setListQuery, watchHit, setWatchHit, starting, selected, setSelected, show, setShow, name, setName, files, setFiles, busy, message, setMessage, progress, fileInput, tenders, documents, insights, quantities, counts, todos, job, analyzing, analysisProgress, rows, visibleRows, fileRows, currentTender, exportBlock, analyze, removeFile, removeTender, save, open, setDialogOpen };
}

export type TenderWorkspace = ReturnType<typeof useTenderWorkspace>;
