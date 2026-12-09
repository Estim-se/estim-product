// Platform admin: open WhatsApp requests and per-company WhatsApp status (flag WHATSAPP_ONBOARDING).
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { loadWhatsAppAdmin, manageWhatsAppRequest } from '@/lib/whatsapp-admin.functions';
import type { WhatsAppFailureReason, WhatsAppRequestStatus } from '@/lib/whatsapp-onboarding';
import { Icon } from './icon';

export const STATUS_TEXT: Record<WhatsAppRequestStatus, string> = { requested: 'Begärd', in_progress: 'Pågår', connected: 'Ansluten', failed: 'Misslyckad', cancelled: 'Avbruten' };
const REASONS: [WhatsAppFailureReason, string][] = [['number_in_whatsapp_app', 'Numret används i WhatsApp-appen'], ['code_not_received', 'Koden kom inte fram'], ['display_name_rejected', 'Visningsnamnet nekades'], ['other', 'Annat']];
const when = (iso: string) => new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });

type Manage =
  | { kind: 'in_progress'; id: string }
  | { kind: 'failed'; id: string; reason: WhatsAppFailureReason; note?: string }
  | { kind: 'cancelled'; id: string; note?: string }
  | { kind: 'connect'; companyId: string; phoneNumberId: string; requestId?: string };

export function useWhatsAppAdmin(companyIds: string[], enabled = true) {
  const read = useServerFn(loadWhatsAppAdmin), write = useServerFn(manageWhatsAppRequest), client = useQueryClient();
  const query = useQuery({ queryKey: ['whatsapp-admin', companyIds], queryFn: () => read({ data: { companyIds } }), enabled, staleTime: 30_000, retry: false });
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  async function act(input: Manage) {
    setBusy(true); setMessage('');
    let ok = false;
    try { await write({ data: input }); setMessage('Sparat.'); ok = true; }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Ändringen kunde inte sparas.'); }
    finally { await client.invalidateQueries({ queryKey: ['whatsapp-admin'] }); setBusy(false); }
    return ok;
  }
  return { data: query.data?.enabled ? query.data : null, busy, message, act };
}

function ConnectForm({ companyId, requestId, busy, act }: { companyId: string; requestId?: string; busy: boolean; act: (i: Manage) => Promise<boolean> }) {
  const [value, setValue] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await act({ kind: 'connect', companyId, phoneNumberId: value.trim(), ...(requestId ? { requestId } : {}) })) setValue('');
  }
  return <form className="admin-wa-connect mt12" onSubmit={e => void submit(e)}>
    <label className="field"><span>phone_number_id</span><input className="input" inputMode="numeric" pattern="\d{1,100}" required maxLength={100} value={value} onChange={e => setValue(e.target.value.replace(/\D/g, ''))} /></label>
    <Button variant="prototype" className="btn btn-primary" type="submit" disabled={busy}>Koppla nummer</Button>
  </form>;
}

export function WhatsAppRequestCard({ request, busy, act }: { request: NonNullable<ReturnType<typeof useWhatsAppAdmin>['data']>['requests'][number]; busy: boolean; act: (i: Manage) => Promise<boolean> }) {
  const [panel, setPanel] = useState<'none' | 'cancel' | 'fail'>('none');
  const [reason, setReason] = useState<WhatsAppFailureReason>('other');
  const [note, setNote] = useState('');
  const togglePanel = (next: 'cancel' | 'fail') => {
    setPanel(p => (p === next ? 'none' : next));
    setNote('');
  };
  async function submitPanel(event: FormEvent) {
    event.preventDefault();
    const cleanNote = note.trim() || undefined;
    const ok = panel === 'cancel'
      ? await act({ kind: 'cancelled', id: request.id, ...(cleanNote ? { note: cleanNote } : {}) })
      : await act({ kind: 'failed', id: request.id, reason, ...(cleanNote ? { note: cleanNote } : {}) });
    if (ok) { setPanel('none'); setNote(''); }
  }
  return <li className="card admin-case-card">
    <div className="admin-case-top">
      <span className="admin-case-kind"><Icon name="wa" /><span>WhatsApp – Förfrågan</span></span>
      <span className="chip chip-line">{STATUS_TEXT[request.status]}</span>
    </div>
    <div className="admin-case-meta">
      <Link to="/admin" search={{ foretag: request.companyId }} className="admin-case-company">{request.companyName}</Link>
      <p className="small">{request.phone} · {request.displayName}</p>
      <p className="small muted">Begärd {when(request.createdAt)}</p>
    </div>
    <div className="row wrap mt12">
      {request.status === 'requested' && <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void act({ kind: 'in_progress', id: request.id })}>Markera pågår</Button>}
      <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} aria-expanded={panel === 'cancel'} onClick={() => togglePanel('cancel')}>Avsluta ärende</Button>
      <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} aria-expanded={panel === 'fail'} onClick={() => togglePanel('fail')}>Markera misslyckad</Button>
    </div>
    {panel !== 'none' && <form className="admin-wa-panel mt12" onSubmit={e => void submitPanel(e)}>
      {panel === 'fail' && <label className="field"><span>Orsak (visas för kunden)</span><select className="input sm" value={reason} disabled={busy} onChange={e => setReason(e.target.value as WhatsAppFailureReason)}>{REASONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}
      <label className="field"><span>Notering för övriga admins (valfri)</span><input className="input sm" maxLength={200} placeholder={panel === 'cancel' ? 'T.ex. testkonto eller kunden ångrade sig' : 'T.ex. kontaktade ägaren, väntar på nytt nummer'} value={note} disabled={busy} onChange={e => setNote(e.target.value)} /></label>
      <div className="row wrap">
        <Button variant="prototype" className="btn btn-primary btn-sm" type="submit" disabled={busy}>{panel === 'cancel' ? 'Bekräfta avslut' : 'Bekräfta misslyckad'}</Button>
        <Button variant="prototype" className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => setPanel('none')}>Avbryt</Button>
      </div>
    </form>}
    <ConnectForm companyId={request.companyId} requestId={request.id} busy={busy} act={act} />
  </li>;
}

/** Open incoming cases ('Inkomna ärenden') on the platform admin dashboard; renders nothing while the flag is off. */
export function WhatsAppRequestsPanel({ admin, companyId }: { admin: ReturnType<typeof useWhatsAppAdmin>; companyId?: string }) {
  if (!admin.data) return null;
  const requests = companyId ? admin.data.requests.filter(r => r.companyId === companyId) : admin.data.requests;
  return <section className="admin-wa" aria-label="Inkomna ärenden">
    <div className="admin-wa-head">
      <h2>Inkomna ärenden</h2>
      {requests.length > 0 && <span className="admin-tab-n">{requests.length}</span>}
    </div>
    {admin.message && <p role="status" className="team-message mt8">{admin.message}</p>}
    {requests.length ? <ul className="admin-case-list">{requests.map(r => <WhatsAppRequestCard key={r.id} request={r} busy={admin.busy} act={admin.act} />)}</ul> : <p className="small muted mt8">Inga inkomna ärenden just nu.</p>}
  </section>;
}

/** WhatsApp status and phone_number_id for one company, with a manual 'Koppla nummer'. */
export function CompanyWhatsApp({ companyId, admin }: { companyId: string; admin: ReturnType<typeof useWhatsAppAdmin> }) {
  const row = admin.data?.companies.find(c => c.companyId === companyId);
  if (!admin.data || !row) return null;
  const requests = admin.data.requests.filter(r => r.companyId === companyId);
  return <section className="mt12" aria-label="WhatsApp">
    <h3>WhatsApp</h3>
    <p className="small">{row.phoneNumberId ? <>Ansluten · phone_number_id {row.phoneNumberId}</> : row.requestStatus ? STATUS_TEXT[row.requestStatus] : 'Inte ansluten'}</p>
    {admin.message && <p role="status" className="team-message mt8">{admin.message}</p>}
    {requests.length ? <ul className="admin-case-list">{requests.map(request => <WhatsAppRequestCard key={request.id} request={request} busy={admin.busy} act={admin.act} />)}</ul> : <ConnectForm companyId={companyId} busy={admin.busy} act={admin.act} />}
  </section>;
}
