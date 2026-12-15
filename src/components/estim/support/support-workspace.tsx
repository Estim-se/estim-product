// Admin Support Mode (flags SUPPORT_MODE; changes SUPPORT_ADMIN): the customer view a platform admin opens from
// Administration. Strictly separate from the admin's own workspace: it reads only through src/lib/support/
// support.functions.ts, never useWorkspace, the real store or any customer-side server function, and it mounts only
// pure presentational pieces (v2 layout/controls, Icon). It is read-only unless SUPPORT_ADMIN is on for the company;
// then support-admin.tsx edits what every member may edit. Nothing here can queue a job, call the AI or send.
// Data lives only in this tab's query cache under 'support-*' keys (gcTime 0, no browser storage) and is removed on a
// refusal, on exit and when the view unmounts. Access is checked every SUPPORT_CHECK_MS without reading data, and
// the view closes at once when its data leaves the cache by any other path (sign-out clears the whole cache).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useNavigate } from '@tanstack/react-router';
import { checkSupportAccess, endSupportSession, loadSupportThread, loadSupportWorkspace } from '@/lib/support/support.functions';
import {
  SUPPORT_CHECK_MS,
  SUPPORT_REFRESH_MS,
  latestQuotes,
  supportCheckKey,
  supportDenyMessage,
  supportQueryKey,
  supportThreadKey as threadKey,
  supportDenyCode,
  supportErrorText,
  supportQuoteForCalc,
  type SupportSnapshot,
} from '@/lib/support/support-rules';
import { calc, kr } from '@/lib/quote';
import { threadUiStatus } from '@/lib/ui-status';
import { Card, Page, Section } from '../v2/layout';
import { Btn, EmptyState, Pill } from '../v2/controls';
import { Loading, StatePage } from '../v2/scope';
import { CompanyEditor, DocumentsEditor, MomentsEditor, SupportAdminNotice, SupportChanges } from './support-admin';
import { useSupportAdmin, type SupportAdminView } from './use-support-admin';
import { CompanyDiagnosticsPanel, ThreadDiagnosticsPanel } from './support-diagnostics';
import { IntegrationsView } from './support-integrations';
import { useSupportIntegrations } from './use-support-integrations';


type Tab = 'oversikt' | 'inkorg' | 'offerter' | 'foretag' | 'dokument' | 'diagnostik' | 'kanaler';
const TABS: [Tab, string][] = [['oversikt', 'Översikt'], ['inkorg', 'Inkorg'], ['offerter', 'Offerter'], ['foretag', 'Företag'], ['dokument', 'Dokument'], ['diagnostik', 'Diagnostik']];
// Every query key the support view uses; all are removed on exit, on a refusal and when the route unmounts.
const SUPPORT_KEYS = ['support-workspace', 'support-thread', 'support-check', 'support-admin', 'support-diagnostics', 'support-thread-diagnostics', 'support-integrations'] as const;

const when = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
const text = (value: unknown) => typeof value === 'string' ? value : '';

export function SupportBanner({ companyName, onExit, exiting, editable = false }: { companyName: string; onExit: () => void; exiting: boolean; editable?: boolean }) {
  return <div className="support-banner" role="status" aria-live="polite" style={{ position: 'sticky', top: 0, zIndex: 50, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', background: '#7a2e0e', color: '#fff' }}>
    <span><strong>Supportläge</strong> · {companyName || 'Företag'} · {editable
      ? 'Ändringar du sparar gäller direkt hos kunden och loggas. Inget skickas till kunder.'
      : 'Endast läsning. Inget du gör här ändrar eller skickar något.'}</span>
    <Btn variant="light" onClick={onExit} disabled={exiting}>{exiting ? 'Avslutar…' : 'Avsluta supportläge'}</Btn>
  </div>;
}

type Phase = { kind: 'live' } | { kind: 'refused'; error: unknown } | { kind: 'exited' };

/**
 * Holds only the phase. A refusal or an exit unmounts the live view first (so its queries stop and cannot be read
 * again), then the support queries are removed; the closed states read nothing.
 */
export function SupportWorkspace({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const end = useServerFn(endSupportSession);
  const [phase, setPhase] = useState<Phase>({ kind: 'live' });
  const [exiting, setExiting] = useState(false);

  const clear = useCallback(() => {
    for (const key of SUPPORT_KEYS) void queryClient.cancelQueries({ queryKey: [key] });
    for (const key of SUPPORT_KEYS) queryClient.removeQueries({ queryKey: [key] });
  }, [queryClient]);
  // Removed after the live view has unmounted, and again when leaving the route by any path.
  useEffect(() => { if (phase.kind !== 'live') clear(); }, [phase, clear]);
  // Leaving the route by any path removes them too. React's development double mount (StrictMode: unmount and mount
  // again at once) is not leaving: removing then would look like a sign-out to the view that just mounted and close
  // it, so the removal waits one tick and is dropped when the view is mounted again by then.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => { if (!mounted.current) clear(); }, 0);
    };
  }, [clear]);

  const exit = useCallback(async () => {
    setExiting(true);
    setPhase({ kind: 'exited' });
    try { await end({ data: { companyId } }); } catch { /* the data is cleared either way */ }
    await navigate({ to: '/admin', search: { foretag: companyId } });
  }, [end, companyId, navigate]);
  const onRefused = useCallback((error: unknown) => setPhase({ kind: 'refused', error }), []);

  if (phase.kind === 'live') return <LiveSupportView companyId={companyId} onRefused={onRefused} onExit={() => void exit()} exiting={exiting} />;
  const banner = <SupportBanner companyName="" onExit={() => void exit()} exiting={exiting || phase.kind === 'exited'} />;
  if (phase.kind === 'exited') return <>{banner}<StatePage><Loading label="Avslutar supportläget…" shape="page" className="mt24" /></StatePage></>;
  const code = supportDenyCode(phase.error);
  return <>
    {banner}
    <StatePage card><div className="mt24" role="alert"><h1>Kundvyn är stängd</h1><p className="mt12">{supportErrorText(phase.error)}</p>{code === 'session' && <p className="muted small mt8">Logga in igen och öppna kundvyn från Administration.</p>}</div></StatePage>
  </>;
}

function LiveSupportView({ companyId, onRefused, onExit, exiting }: { companyId: string; onRefused: (error: unknown) => void; onExit: () => void; exiting: boolean }) {
  const read = useServerFn(loadSupportWorkspace);
  const [tab, setTab] = useState<Tab>('oversikt');
  // The first read records 'open', later ones 'refresh'.
  const opened = useRef(false);
  const query = useQuery({
    queryKey: supportQueryKey(companyId),
    queryFn: async () => {
      const snapshot = await read({ data: { companyId, refresh: opened.current } });
      opened.current = true;
      return snapshot;
    },
    gcTime: 0,
    staleTime: SUPPORT_REFRESH_MS,
    retry: false,
    refetchInterval: SUPPORT_REFRESH_MS,
    refetchOnWindowFocus: true,
  });
  // The gate alone, often and without data, so a lost access closes the view within SUPPORT_CHECK_MS.
  const check = useServerFn(checkSupportAccess);
  const access = useQuery({
    queryKey: supportCheckKey(companyId),
    queryFn: () => check({ data: { companyId } }),
    enabled: query.isSuccess,
    gcTime: 0,
    retry: false,
    refetchInterval: SUPPORT_CHECK_MS,
    refetchOnWindowFocus: true,
  });
  // A refusal (signed out, session revoked, admin role removed, flag off, company deactivated, no access record) or
  // a failed check closes the view; the data read so far is never shown again.
  useEffect(() => { if (query.isError) onRefused(query.error); }, [query.isError, query.error, onRefused]);
  useEffect(() => { if (access.isError) onRefused(access.error); }, [access.isError, access.error, onRefused]);
  // The data left the cache while the view is open (sign-out clears every query): close at once.
  const queryClient = useQueryClient();
  useEffect(() => queryClient.getQueryCache().subscribe(event => {
    const [key, id] = event.query.queryKey as unknown[];
    if (event.type === 'removed' && key === 'support-workspace' && id === companyId) onRefused(new Error(supportDenyMessage('session')));
  }), [queryClient, companyId, onRefused]);

  // Phase 3: the editors' data, only once the view has opened; null while SUPPORT_ADMIN is off (read-only view).
  const admin = useSupportAdmin(companyId, query.isSuccess, onRefused);
  // Phase 4: the "Kanaler" tab appears only when SUPPORT_INTEGRATIONS answers for this company.
  const integrations = useSupportIntegrations(companyId, query.isSuccess, onRefused);
  const tabs = integrations.data || integrations.failed ? [...TABS, ['kanaler', 'Kanaler'] as [Tab, string]] : TABS;

  const snapshot: SupportSnapshot | null = query.isError ? null : query.data ?? null;
  if (!snapshot) return <><SupportBanner companyName="" onExit={onExit} exiting={exiting} /><StatePage><Loading label="Läser kundvyn…" shape="page" className="mt24" /></StatePage></>;

  return <div className="support-workspace" data-support-company={snapshot.company.id}>
    <SupportBanner companyName={snapshot.company.name} onExit={onExit} exiting={exiting} editable={Boolean(admin?.ready) || Boolean(integrations.data?.whatsapp.actions)} />
    <Page title={snapshot.company.name} subtitle={`Kundvy i läsläge · läst ${when(snapshot.readAt)}`}>
      <div className="admin-tabs" role="tablist" aria-label="Kundvyn">
        {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={`admin-tab${tab === key ? ' on' : ''}`} onClick={() => setTab(key)}>{label}</button>)}
      </div>
      {snapshot.truncated.length > 0 && <p className="muted small mt8" role="note">Visar de senaste posterna; äldre finns men visas inte här ({snapshot.truncated.join(', ')}).</p>}
      <div role="tabpanel" className="mt16">
        {tab === 'oversikt' && <Overview snapshot={snapshot} />}
        {tab === 'inkorg' && <Inbox snapshot={snapshot} companyId={companyId} />}
        {tab === 'offerter' && <Quotes snapshot={snapshot} />}
        {tab === 'foretag' && <Company snapshot={snapshot} companyId={companyId} admin={admin} />}
        {tab === 'dokument' && (admin ? <Card><SupportAdminNotice admin={admin} /><DocumentsEditor companyId={companyId} admin={admin} /></Card> : <Documents snapshot={snapshot} />)}
        {tab === 'diagnostik' && <CompanyDiagnosticsPanel companyId={companyId} />}
        {tab === 'kanaler' && (integrations.data
          ? <IntegrationsView data={integrations.data} companyId={companyId} onRefused={onRefused} />
          : integrations.failed ? <Card><p className="small" role="alert">Kanalerna kunde inte läsas.</p></Card> : <Loading label="Läser kanaler…" shape="page" />)}
      </div>
    </Page>
  </div>;
}

function Overview({ snapshot }: { snapshot: SupportSnapshot }) {
  const waiting = snapshot.threads.filter(t => t.status === 'svar').length;
  const drafts = snapshot.drafts.filter(d => text(d.text).trim()).length;
  const quotes = latestQuotes(snapshot.quotes).length;
  return <Card>
    <dl className="support-stats" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 12 }}>
      <div><dt className="muted small">Konversationer</dt><dd>{snapshot.threads.length}</dd></div>
      <div><dt className="muted small">Väntar på svar</dt><dd>{waiting}</dd></div>
      <div><dt className="muted small">Utkast</dt><dd>{drafts}</dd></div>
      <div><dt className="muted small">Offerter</dt><dd>{quotes}</dd></div>
      <div><dt className="muted small">Kunder</dt><dd>{snapshot.customers.length}</dd></div>
    </dl>
  </Card>;
}

function Inbox({ snapshot, companyId }: { snapshot: SupportSnapshot; companyId: string }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState(false);
  const customers = useMemo(() => new Map(snapshot.customers.map(c => [c.id, c])), [snapshot.customers]);
  if (!snapshot.threads.length) return <EmptyState title="Inga konversationer" />;
  const thread = snapshot.threads.find(t => t.id === selected) ?? null;
  return <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px,1fr) 2fr', gap: 16 }}>
    <ul className="support-thread-list" aria-label="Konversationer" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {snapshot.threads.map(t => {
        const customer = t.customer_id ? customers.get(t.customer_id) : undefined;
        const status = threadUiStatus(t.status);
        return <li key={t.id}>
          <button type="button" aria-current={t.id === selected} onClick={() => { setSelected(t.id); setDiagnostics(false); }} className={`support-thread${t.id === selected ? ' on' : ''}`} style={{ width: '100%', textAlign: 'left', padding: '8px 10px', borderRadius: 8, background: t.id === selected ? 'rgba(0,0,0,.06)' : 'transparent' }}>
            <strong>{customer?.name || customer?.email || customer?.phone || 'Okänd kund'}</strong>
            <span className="muted small"> · {t.channel}</span>
            <div className="small">{t.job || 'Ingen jobbtitel'}</div>
            <div className="small muted"><Pill tone={status.tone}>{status.label}</Pill> {when(t.last_message_at)}</div>
          </button>
        </li>;
      })}
    </ul>
    <div>{thread ? <>
      <Conversation snapshot={snapshot} companyId={companyId} threadId={thread.id} />
      <Section id="support-thread-diagnostics" label="Diagnostik">
        {/* Read only while open: why the draft, quote and automatic reply look as they do. Nothing reruns or sends. */}
        <Btn variant="light" onClick={() => setDiagnostics(open => !open)} aria-expanded={diagnostics}>{diagnostics ? 'Dölj diagnostik' : 'Visa diagnostik'}</Btn>
        {diagnostics && <ThreadDiagnosticsPanel key={thread.id} companyId={companyId} threadId={thread.id} />}
      </Section>
    </> : <EmptyState title="Välj en konversation" />}</div>
  </div>;
}

function Conversation({ snapshot, companyId, threadId }: { snapshot: SupportSnapshot; companyId: string; threadId: string }) {
  const read = useServerFn(loadSupportThread);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: threadKey(companyId, threadId),
    queryFn: () => read({ data: { companyId, threadId } }),
    gcTime: 0,
    retry: false,
    refetchInterval: SUPPORT_REFRESH_MS,
  });
  // A refused conversation read means access ended: the whole view is read again, and closes on its refusal.
  useEffect(() => { if (query.isError) void queryClient.invalidateQueries({ queryKey: supportQueryKey(companyId) }); }, [query.isError, queryClient, companyId]);
  const thread = snapshot.threads.find(t => t.id === threadId)!;
  const draft = snapshot.drafts.find(d => d.thread_id === threadId && text(d.text).trim());
  const quote = latestQuotes(snapshot.quotes.filter(q => q.thread_id === threadId))[0];
  return <div>
    <Section id="support-conversation" label={thread.job || 'Konversation'}>
      {thread.why && <p className="small muted">{thread.why}</p>}
      {query.isError ? <p role="alert">{supportErrorText(query.error)}</p>
        : !query.data ? <Loading label="Läser konversationen…" />
        : <ol className="support-messages" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
          {query.data.truncated && <li className="muted small">Visar de senaste meddelandena.</li>}
          {query.data.messages.map(m => <li key={m.id} className="support-message" style={{ padding: 10, borderRadius: 8, background: m.from === 'kund' ? 'rgba(0,0,0,.04)' : 'rgba(0,80,160,.06)' }}>
            <div className="small muted">{m.from} · {m.channel ?? thread.channel} · {when(m.sent_at ?? m.created_at)}{m.delivery_status ? ` · ${m.delivery_status}` : ''}</div>
            {m.email_subject && <div className="small"><strong>{m.email_subject}</strong></div>}
            <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{m.text ?? ''}</p>
          </li>)}
        </ol>}
    </Section>
    <Section id="support-draft" label="Utkast">
      {draft ? <div>
        <p className="small muted">{draft.edited ? 'Ändrat av en person' : 'AI-utkast'}{draft.needs_review ? ' · behöver granskas' : ''} · {when(draft.updated_at)}</p>
        <p style={{ whiteSpace: 'pre-wrap' }}>{draft.text}</p>
        {Array.isArray(draft.warnings) && draft.warnings.length > 0 && <ul className="small">{draft.warnings.map((w, i) => <li key={i}>{typeof w === 'string' ? w : JSON.stringify(w)}</li>)}</ul>}
      </div> : <p className="muted small">Inget utkast.</p>}
    </Section>
    <Section id="support-quote" label="Offert">{quote ? <QuoteSummary quote={quote} /> : <p className="muted small">Ingen offert.</p>}</Section>
  </div>;
}

function QuoteSummary({ quote }: { quote: SupportSnapshot['quotes'][number] }) {
  const q = supportQuoteForCalc(quote);
  const total = calc(q);
  return <div>
    <p className="small">Offert #{q.nr} · version {quote.version ?? 1} · {when(quote.created_at)}</p>
    <table className="small" style={{ width: '100%' }}>
      <thead><tr><th style={{ textAlign: 'left' }}>Rad</th><th>Antal</th><th>Pris</th></tr></thead>
      <tbody>{q.lines.map((l, i) => <tr key={i}><td>{l.t}{l.opt ? ' (tillval)' : ''}</td><td>{l.q} {l.u}</td><td>{kr(l.p)}</td></tr>)}</tbody>
    </table>
    <p className="small mt8">Totalt inkl. moms {kr(total.inkl)} · ROT-avdrag {kr(total.av)} · Att betala {kr(total.betala)}</p>
  </div>;
}

function Quotes({ snapshot }: { snapshot: SupportSnapshot }) {
  const list = latestQuotes(snapshot.quotes);
  if (!list.length) return <EmptyState title="Inga offerter" />;
  const threads = new Map(snapshot.threads.map(t => [t.id, t]));
  return <div style={{ display: 'grid', gap: 12 }}>
    {list.map(quote => <Card key={quote.id}>
      <p className="small muted">{(quote.thread_id && threads.get(quote.thread_id)?.job) || 'Konversation utanför listan'}</p>
      <QuoteSummary quote={quote} />
    </Card>)}
  </div>;
}

function Company({ snapshot, companyId, admin }: { snapshot: SupportSnapshot; companyId: string; admin: SupportAdminView | null }) {
  const c = snapshot.company;
  const channelTypes = [...new Set(snapshot.channels.map(ch => ch.type))];
  return <div style={{ display: 'grid', gap: 12 }}>
    <Card>
      <Section id="support-company" label="Företagsuppgifter">
        <dl className="small">
          <dt className="muted">Timpris (exkl. moms)</dt><dd>{kr(Number(c.hourly_rate_ex_vat) || 0)}</dd>
          <dt className="muted">Framkörning</dt><dd>{kr(Number(c.travel_fee) || 0)}</dd>
          <dt className="muted">Svarsadress</dt><dd>{c.reply_to_email || '–'}</dd>
          <dt className="muted">Signatur</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{c.signature || '–'}</dd>
        </dl>
        {admin && <><SupportAdminNotice admin={admin} /><CompanyEditor companyId={companyId} admin={admin} /></>}
      </Section>
    </Card>
    <Card>
      <Section id="support-channels" label="Kanaler">
        <p className="small">WhatsApp: {channelTypes.includes('whatsapp') ? 'ansluten' : 'inte ansluten'}</p>
        {snapshot.email.length ? snapshot.email.map((e, i) => <p key={i} className="small">E-post: {e.email ?? '–'} · {e.status ?? 'okänd status'}</p>) : <p className="small">E-post: inte ansluten</p>}
        {channelTypes.filter(t => t !== 'whatsapp').map(t => <p key={t} className="small">{t}: ansluten</p>)}
      </Section>
    </Card>
    <Card>
      <Section id="support-prices" label="Prislista" count={snapshot.moments.length}>
        {admin ? <MomentsEditor companyId={companyId} admin={admin} /> : snapshot.moments.length ? <table className="small" style={{ width: '100%' }}>
          <thead><tr><th style={{ textAlign: 'left' }}>Moment</th><th>Enhet</th><th>Timmar/enhet</th><th>Material/enhet</th><th>Aktiv</th></tr></thead>
          <tbody>{snapshot.moments.map(m => <tr key={m.id}><td>{m.name}</td><td>{m.unit ?? ''}</td><td>{m.hours_per_unit ?? ''}</td><td>{m.material_per_unit_ex_vat != null ? kr(Number(m.material_per_unit_ex_vat)) : ''}</td><td>{m.active === false ? 'Nej' : 'Ja'}</td></tr>)}</tbody>
        </table> : <p className="muted small">Ingen prislista.</p>}
      </Section>
    </Card>
    {admin && <SupportChanges admin={admin} />}
  </div>;
}

function Documents({ snapshot }: { snapshot: SupportSnapshot }) {
  if (!snapshot.documents.length) return <EmptyState title="Inga dokument" />;
  return <Card>
    <ul className="small" aria-label="Dokument">
      {snapshot.documents.map(d => <li key={d.id}><strong>{d.name || d.file_name}</strong>{d.doc_type ? ` · ${d.doc_type}` : ''} · {when(d.uploaded_at)}{d.description ? <div className="muted">{d.description}</div> : null}</li>)}
    </ul>
    <p className="muted small mt8">Filerna öppnas inte i supportläget.</p>
  </Card>;
}
