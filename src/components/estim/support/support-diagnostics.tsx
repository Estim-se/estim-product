// Admin Support Mode, phase 2 (flag SUPPORT_MODE): the read-only diagnostics in the support view. Reads only through
// loadSupportDiagnostics / loadSupportThreadDiagnostics (same gate and audit as the rest of the view), only while the
// tab or section is open, under 'support-*' query keys with gcTime 0 that the view removes on exit or refusal. Nothing
// here can rerun the AI, queue a job, send or change a setting: there are no actions, only explanations.
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { loadSupportDiagnostics, loadSupportThreadDiagnostics } from '@/lib/support/support.functions';
import { SUPPORT_REFRESH_MS, supportErrorText, supportQueryKey } from '@/lib/support/support-rules';
import {
  supportDiagnosticsKey,
  supportThreadDiagnosticsKey,
  type CompanyDiagnostics,
  type ThreadDiagnostics,
} from '@/lib/support/support-diagnostics-rules';
import type { Json } from '@/integrations/supabase/types';
import type { StatusTone } from '@/lib/ui-status';
import { Card, Section } from '../v2/layout';
import { Pill } from '../v2/controls';
import { Loading } from '../v2/scope';

const when = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
const yes = (value: boolean | null | undefined, unset = 'inte satt') => value === null || value === undefined ? unset : value ? 'på' : 'av';
const json = (value: Json | null | undefined) => JSON.stringify(value ?? null, null, 2);
const table = { width: '100%' } as const;

/** A refused diagnostics read means access ended: the whole view is read again, and closes on its refusal. */
function useRefusalCloses(isError: boolean, companyId: string) {
  const queryClient = useQueryClient();
  useEffect(() => { if (isError) void queryClient.invalidateQueries({ queryKey: supportQueryKey(companyId) }); }, [isError, queryClient, companyId]);
}

function Missing({ missing }: { missing: string[] }) {
  if (!missing.length) return null;
  return <p className="muted small" role="note">Tabeller som saknas (SQL inte applicerad): {missing.join(', ')}.</p>;
}
function Truncated({ truncated }: { truncated: string[] }) {
  if (!truncated.length) return null;
  return <p className="muted small" role="note">Visar de senaste posterna ({truncated.join(', ')}).</p>;
}
const jobTone = (state: string, stuck: boolean): StatusTone => stuck || state === 'failed' || state === 'dead' ? 'risk' : state === 'done' ? 'ok' : 'wait';

export function CompanyDiagnosticsPanel({ companyId }: { companyId: string }) {
  const read = useServerFn(loadSupportDiagnostics);
  const query = useQuery({
    queryKey: supportDiagnosticsKey(companyId),
    queryFn: () => read({ data: { companyId } }),
    gcTime: 0,
    retry: false,
    refetchInterval: SUPPORT_REFRESH_MS,
  });
  useRefusalCloses(query.isError, companyId);
  if (query.isError) return <p role="alert">{supportErrorText(query.error)}</p>;
  if (!query.data) return <Loading label="Läser diagnostik…" />;
  return <CompanyDiagnosticsView d={query.data} />;
}

export function CompanyDiagnosticsView({ d }: { d: CompanyDiagnostics }) {
  const whatsapp = d.channels.filter(c => c.type === 'whatsapp');
  const stuck = d.aiJobs.filter(j => j.stuck).length;
  const failedJobs = d.aiJobs.filter(j => j.state === 'failed').length;
  const featuresOn = d.features.filter(f => f.on);
  return <div style={{ display: 'grid', gap: 12 }} className="support-diagnostics">
    <p className="muted small">Läst {when(d.readAt)}. Endast läsning: inga jobb startas och inget skickas härifrån. Nycklar, tokens och fullständiga nummer visas aldrig.</p>
    <Missing missing={d.missing} />
    <Truncated truncated={d.truncated} />
    <Card>
      <Section id="support-diag-channels" label="Kanaler">
        <p className="small">WhatsApp: {whatsapp.length ? whatsapp.map(c => `nummer-id ${c.number ?? '–'} (sedan ${when(c.createdAt)})`).join(', ') : 'inget nummer kopplat'}</p>
        <p className="small">Utskick via WhatsApp är {d.sending.whatsappSendConfigured ? 'konfigurerat på servern' : 'inte konfigurerat på servern'}.</p>
        {d.whatsappRequests.length > 0 && <table className="small" style={table} aria-label="WhatsApp-förfrågningar">
          <thead><tr><th style={{ textAlign: 'left' }}>Förfrågan</th><th>Status</th><th>Orsak</th><th>Ändrad</th></tr></thead>
          <tbody>{d.whatsappRequests.map((r, i) => <tr key={i}><td>{r.displayName ?? '–'} {r.phone ?? ''}</td><td>{r.status}</td><td>{r.failureReason ?? ''}</td><td>{when(r.updatedAt)}</td></tr>)}</tbody>
        </table>}
        {d.email.length ? d.email.map((e, i) => <p key={i} className="small">E-post: {e.email ?? '–'} · {e.provider ?? 'okänd leverantör'} · <Pill tone={e.status === 'active' ? 'ok' : 'warn'}>{e.status ?? 'okänd status'}</Pill> · senaste händelse {when(e.lastEventAt)}{e.watchAddress ? ` · bevakar ${e.watchAddress}` : ''}</p>)
          : <p className="small">E-post: ingen anslutning.</p>}
      </Section>
    </Card>
    <Card>
      <Section id="support-diag-autoreply" label="Automatiska svar">
        <p className="small">WhatsApp automatiskt svar (företaget): {yes(d.autoReply.companyWhatsappAutoReply)}</p>
        <p className="small">Kanalmodulen (CHANNEL_AUTOREPLY): {d.autoReply.moduleChannels.length ? d.autoReply.moduleChannels.join(', ') : 'inga kanaler'} · schemalagd körning {d.autoReply.workerLive ? 'aktiv' : 'inte aktiv'} (senast {when(d.autoReply.workerLastRunAt)})</p>
        {d.autoReply.moduleChannels.length > 0 && !d.autoReply.workerLive && <p className="small" role="note">Modulen tar bara över sina kanaler medan körningen är aktiv; annars gäller de vanliga inställningarna.</p>}
        {d.autoReply.channelSettings.length > 0 && <table className="small" style={table} aria-label="Kanalinställningar">
          <thead><tr><th style={{ textAlign: 'left' }}>Kanal</th><th>Läge</th><th>Väntetid</th><th>Ledtid</th><th>Tyst tid</th><th>Ändrad</th></tr></thead>
          <tbody>{d.autoReply.channelSettings.map(s => <tr key={s.channel}><td>{s.channel}</td><td>{s.mode ?? '–'}</td><td>{s.waitMinutes ?? '–'} min</td><td>{s.leadMinutes ?? '–'} min</td><td>{s.quietFrom ?? '–'}–{s.quietTo ?? '–'}</td><td>{when(s.updatedAt)}</td></tr>)}</tbody>
        </table>}
        <p className="small">Lätta priser: {d.autoReply.lightPrices.length ? d.autoReply.lightPrices.map(p => `${p.channel} ${p.on ? 'på' : 'av'}`).join(', ') : 'av för alla kanaler'}</p>
        <p className="small">Inkorgsnotiser senast körda: {when(d.inboxNotifyLastRunAt)}</p>
        {d.autoreplyJobs.length > 0 && <table className="small" style={table} aria-label="Automatiska svarsjobb">
          <thead><tr><th style={{ textAlign: 'left' }}>Konversation</th><th>Status</th><th>Försök</th><th>Planerad</th><th>Fel</th></tr></thead>
          <tbody>{d.autoreplyJobs.map((j, i) => <tr key={i}><td>{j.threadId.slice(0, 8)}</td><td>{j.status}</td><td>{j.attempts ?? 0}</td><td>{when(j.dueAt)}</td><td>{j.lastError ?? ''}</td></tr>)}</tbody>
        </table>}
      </Section>
    </Card>
    <Card>
      <Section id="support-diag-ai" label="AI-jobb och fel" count={d.aiJobs.length}>
        <p className="small">{stuck} fastnade (köade/körande i över 10 minuter) · {failedJobs} misslyckade av de senaste {d.aiJobs.length}.</p>
        {d.aiJobs.length > 0 && <table className="small" style={table} aria-label="AI-jobb">
          <thead><tr><th style={{ textAlign: 'left' }}>Konversation</th><th>Läge</th><th>Typ</th><th>Skapad</th><th>Ändrad</th></tr></thead>
          <tbody>{d.aiJobs.map(j => <tr key={j.id}><td>{j.threadId.slice(0, 8)}</td><td><Pill tone={jobTone(j.state, j.stuck)}>{j.stuck ? `${j.state} (fastnat)` : j.state}</Pill></td><td>{j.interpret ? 'tolkning + utkast' : 'utkast'}</td><td>{when(j.createdAt)}</td><td>{when(j.updatedAt)}</td></tr>)}</tbody>
        </table>}
        {d.aiErrors.length > 0 ? <table className="small mt8" style={table} aria-label="AI-fel">
          <thead><tr><th style={{ textAlign: 'left' }}>Steg</th><th>Modell</th><th>Fel</th><th>Tid</th><th>När</th></tr></thead>
          <tbody>{d.aiErrors.map((c, i) => <tr key={i}><td>{c.step} {c.promptVersion ? `(${c.promptVersion})` : ''}</td><td>{c.model ?? '–'}</td><td>{c.error ?? ''}</td><td>{c.durationMs ?? '–'} ms</td><td>{when(c.createdAt)}</td></tr>)}</tbody>
        </table> : <p className="muted small">Inga AI-fel.</p>}
      </Section>
    </Card>
    <Card>
      <Section id="support-diag-delivery" label="Leveransfel" count={d.deliveryErrors.length}>
        {d.deliveryErrors.length ? <table className="small" style={table} aria-label="Leveransfel">
          <thead><tr><th style={{ textAlign: 'left' }}>Konversation</th><th>Kanal</th><th>Status</th><th>Fel</th><th>När</th></tr></thead>
          <tbody>{d.deliveryErrors.map((m, i) => <tr key={i}><td>{m.threadId.slice(0, 8)}</td><td>{m.channel ?? '–'}</td><td>{m.status ?? '–'}</td><td>{m.error ?? ''}</td><td>{when(m.createdAt)}</td></tr>)}</tbody>
        </table> : <p className="muted small">Inga leveransfel.</p>}
      </Section>
    </Card>
    <Card>
      <Section id="support-diag-features" label="Funktioner på för företaget" count={featuresOn.length}>
        {featuresOn.length ? <ul className="small">{featuresOn.map(f => <li key={f.name}><strong>{f.name}</strong> · {f.label}{f.parts.length ? ` (${f.parts.join(', ')})` : ''}</li>)}</ul> : <p className="muted small">Inga listade funktioner är på.</p>}
        {d.documentSettings && <p className="small muted">Dokumentinställningar: {d.documentSettings.map((v, i) => `[${i}] ${v ? 'på' : 'av'}`).join(' · ')}</p>}
      </Section>
    </Card>
  </div>;
}

export function ThreadDiagnosticsPanel({ companyId, threadId }: { companyId: string; threadId: string }) {
  const read = useServerFn(loadSupportThreadDiagnostics);
  const query = useQuery({
    queryKey: supportThreadDiagnosticsKey(companyId, threadId),
    queryFn: () => read({ data: { companyId, threadId } }),
    gcTime: 0,
    retry: false,
    refetchInterval: SUPPORT_REFRESH_MS,
  });
  useRefusalCloses(query.isError, companyId);
  if (query.isError) return <p role="alert">{supportErrorText(query.error)}</p>;
  if (!query.data) return <Loading label="Läser diagnostik…" />;
  return <ThreadDiagnosticsView d={query.data} />;
}

export function ThreadDiagnosticsView({ d }: { d: ThreadDiagnostics }) {
  const t = d.thread;
  return <div style={{ display: 'grid', gap: 10 }} className="support-thread-diagnostics">
    <Missing missing={d.missing} />
    <Truncated truncated={d.truncated} />
    <p className="small">Status {t.status} · kanal {t.channel} · autopilot {yes(t.autopilot)} · WhatsApp-val för konversationen {yes(t.whatsappAutoOverride, 'ärver företagets')} · kanalmodulens val {yes(t.moduleOverride, 'ärver kanalens')}{t.suggestedMerge ? ' · föreslagen sammanslagning' : ''}</p>
    <Section id="support-diag-drafts" label="Utkast och automatisk sändning" count={d.drafts.length}>
      {d.drafts.length ? d.drafts.map(draft => <div key={draft.id} className="small" style={{ padding: 8, borderRadius: 8, background: 'rgba(0,0,0,.03)', marginBottom: 8 }}>
        <p>{draft.edited ? 'Ändrat av en person' : 'AI-utkast'}{draft.variant ? ` · ${draft.variant}` : ''} · {when(draft.updatedAt)} · {draft.attachmentCount} bilagor</p>
        <p>Verifierad svarstyp: {draft.safetyKind ?? (draft.safetyRecord ? `${draft.safetyRecord.kind} (gäller inte längre: texten har ändrats)` : 'ingen')}</p>
        <p><strong>{draft.blockText ?? 'Spärregeln kunde inte läsas.'}</strong></p>
        {draft.holdReasons.length > 0 && <ul>{draft.holdReasons.map(r => <li key={r}>{r}</li>)}</ul>}
        {Array.isArray(draft.warnings) && draft.warnings.length > 0 && <ul aria-label="Varningar">{draft.warnings.map((w, i) => <li key={i}>{typeof w === 'string' ? w : JSON.stringify(w)}</li>)}</ul>}
      </div>) : <p className="muted small">Inget utkast.</p>}
      <p className="muted small">Lätta priser för kanalen: {d.lightPrices ? 'på' : 'av'}.</p>
    </Section>
    {d.personHold && <Section id="support-diag-hold" label="Sparad text från en person">
      <p className="small">{d.personHold.byPerson ? 'Skriven av en person' : 'AI-text'} · sparad {when(d.personHold.heldAt)}</p>
      <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{d.personHold.personText}</p>
      {d.personHold.aiText && <><p className="small muted">AI:s förslag ({when(d.personHold.aiAt)}):</p><p className="small" style={{ whiteSpace: 'pre-wrap' }}>{d.personHold.aiText}</p></>}
    </Section>}
    <Section id="support-diag-interpretation" label="Tolkning">
      {d.interpretation ? <details><summary className="small">Visa tolkningen (som AI:n sparade den)</summary><pre className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 400, overflow: 'auto' }}>{json(d.interpretation)}</pre></details> : <p className="muted small">Ingen tolkning.</p>}
    </Section>
    <Section id="support-diag-quotes" label="Offertversioner" count={d.quoteVersions.length}>
      {d.quoteVersions.length ? <table className="small" style={table}>
        <thead><tr><th style={{ textAlign: 'left' }}>Offert</th><th>Status</th><th>Rader</th><th>Ägare</th><th>Prisform</th><th>Skapad</th></tr></thead>
        <tbody>{d.quoteVersions.map(q => <tr key={q.id}><td>#{q.nr} v{q.version ?? 1}{q.addOn ? ' (tillägg)' : ''}</td><td>{q.status ?? '–'}</td><td>{Array.isArray(q.lines) ? q.lines.length : 0}</td><td>{q.owners ?? '–'}</td><td>{q.prisform ?? '–'}</td><td>{when(q.createdAt)}</td></tr>)}</tbody>
      </table> : <p className="muted small">Inga offertversioner.</p>}
      {d.sentQuotes.length > 0 && <table className="small mt8" style={table} aria-label="Skickade offerter">
        <thead><tr><th style={{ textAlign: 'left' }}>Skickad</th><th>Beslut</th><th>Öppnad</th><th>Går ut</th><th>Ersatt</th></tr></thead>
        <tbody>{d.sentQuotes.map((s, i) => <tr key={i}><td>#{s.quoteNr} v{s.quoteVersion} · {when(s.createdAt)}</td><td>{s.decision ?? '–'}{s.decidedAt ? ` ${when(s.decidedAt)}` : ''}{s.decidedReason ? ` · ${s.decidedReason}` : ''}</td><td>{when(s.openedAt)}</td><td>{when(s.expiresAt)}</td><td>{when(s.supersededAt)}</td></tr>)}</tbody>
      </table>}
    </Section>
    <Section id="support-diag-jobs" label="Jobb" count={d.aiJobs.length + d.autoreplyJobs.length}>
      {d.aiJobs.length + d.autoreplyJobs.length === 0 ? <p className="muted small">Inga jobb.</p> : <ul className="small">
        {d.aiJobs.map(j => <li key={j.id}>AI: <Pill tone={jobTone(j.state, j.stuck)}>{j.stuck ? `${j.state} (fastnat)` : j.state}</Pill> {j.interpret ? 'tolkning + utkast' : 'utkast'} · {when(j.createdAt)}</li>)}
        {d.autoreplyJobs.map((j, i) => <li key={i}>Automatiskt svar: {j.status} · försök {j.attempts ?? 0} · planerad {when(j.dueAt)}{j.lastError ? ` · ${j.lastError}` : ''}</li>)}
      </ul>}
    </Section>
    <Section id="support-diag-delivery-thread" label="Leveranser" count={d.messages.length}>
      {d.messages.length ? <table className="small" style={table}>
        <thead><tr><th style={{ textAlign: 'left' }}>Från</th><th>Godkänt</th><th>Status</th><th>Fel</th><th>När</th></tr></thead>
        <tbody>{d.messages.map(m => <tr key={m.id}><td>{m.from}</td><td>{m.from === 'kund' ? '–' : m.approvedByPerson ? 'av en person' : 'automatiskt'}</td><td>{m.status ?? '–'}</td><td>{m.error ?? ''}</td><td>{when(m.sentAt ?? m.createdAt)}</td></tr>)}</tbody>
      </table> : <p className="muted small">Inga meddelanden.</p>}
    </Section>
    <Section id="support-diag-audit" label="Händelser" count={d.audit.length}>
      {d.audit.length ? <ul className="small">{d.audit.map(a => <li key={a.id}>{when(a.createdAt)} · {a.event}{a.actorName ? ` · ${a.actorName}` : ''}{a.approvedName ? ` · godkänd av ${a.approvedName}` : ''}</li>)}</ul> : <p className="muted small">Inga händelser.</p>}
      {d.notices.length > 0 && <p className="small muted">Inkorgsnotiser: {d.notices.map(n => `${n.kind} ${when(n.createdAt)}`).join(' · ')}</p>}
    </Section>
  </div>;
}

