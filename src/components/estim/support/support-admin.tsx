// Admin Support Mode, phase 3 (flag SUPPORT_ADMIN, off by default): editors in the customer view for what every
// member of the company may change: company details, the price list and the document library. They call only the
// support server functions (support.functions.ts), which check the gate and SUPPORT_ADMIN and change data only through
// the explicitly authorized database functions. Every save sends just the changed fields with the values the admin
// saw, so a customer's own edit meanwhile is refused instead of overwritten. Owner-only settings (document switches,
// automatic replies, light prices, quote profile) are shown at most as information, never as a control. Nothing here
// sends a message or starts the AI.
import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import {
  supportConfirmDocument,
  supportPrepareDocument,
  supportRemoveDocument,
  supportSaveCompany,
  supportSaveMoment,
  supportUpdateDocument,
} from '@/lib/support/support.functions';
import {
  COMPANY_FIELDS,
  DOCUMENT_FIELDS,
  MOMENT_FIELDS,
  OPERATION_TEXT,
  diffChanges,
  documentWarning,
  supportAdminKey,
  type SupportAdminDocument,
  type SupportAdminMoment,
} from '@/lib/support/support-admin-rules';
import { supportDenyCode, supportErrorText, supportQueryKey } from '@/lib/support/support-rules';
import { DOC_TYPES, docTypeLabel, documentFileError, type DocType } from '@/lib/documents';
import type { Json } from '@/integrations/supabase/types';
import { Card, Section } from '../v2/layout';
import { Btn } from '../v2/controls';

import type { SupportAdminView } from './use-support-admin';
const when = (iso: string) => new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });

/** After a change: read the editors and the view again. After an access refusal the view re-checks and may close. */
function useAfterChange(companyId: string) {
  const queryClient = useQueryClient();
  return (error?: unknown) => {
    const code = error === undefined ? null : supportDenyCode(error);
    void queryClient.invalidateQueries({ queryKey: supportAdminKey(companyId) });
    if (error === undefined || code === 'no_session' || code === 'not_admin' || code === 'session' || code === 'flag_off' || code === 'inactive' || code === 'admin_off') {
      void queryClient.invalidateQueries({ queryKey: supportQueryKey(companyId) });
    }
  };
}

function NotReady({ admin }: { admin: SupportAdminView }) {
  if (admin.ready) return null;
  return <p className="small" role="note">Ändringar kan inte göras ännu: databasdelen (docs/access/support-admin-changes.sql) är inte installerad.</p>;
}
function Status({ text, error }: { text: string; error?: boolean }) {
  if (!text) return null;
  return <p className="small mt8" role={error ? 'alert' : 'status'}>{text}</p>;
}

// ---- Company details -----------------------------------------------------------------------------------------
type CompanyForm = { name: string; signature: string; reply_to_email: string; hourly_rate_ex_vat: string; travel_fee: string };
const companyForm = (c: SupportAdminView['company']): CompanyForm => ({
  name: c.name, signature: c.signature, reply_to_email: c.reply_to_email ?? '', hourly_rate_ex_vat: String(c.hourly_rate_ex_vat), travel_fee: String(c.travel_fee),
});

export function CompanyEditor({ companyId, admin }: { companyId: string; admin: SupportAdminView }) {
  const save = useServerFn(supportSaveCompany);
  const after = useAfterChange(companyId);
  const [form, setForm] = useState<CompanyForm | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean }>({ text: '' });
  const mutation = useMutation({
    mutationFn: (changes: ReturnType<typeof diffChanges<typeof COMPANY_FIELDS[number]>>) => save({ data: { companyId, changes } }),
    onSuccess: () => { setForm(null); setStatus({ text: 'Företagsuppgifterna är sparade.' }); after(); },
    onError: error => { setStatus({ text: supportErrorText(error), error: true }); after(error); },
  });
  if (!form) return <div>
    <Btn variant="light" onClick={() => { setForm(companyForm(admin.company)); setStatus({ text: '' }); }} disabled={!admin.ready}>Ändra företagsuppgifter</Btn>
    <Status {...status} />
  </div>;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const rate = Number(form.hourly_rate_ex_vat.replace(',', '.')), fee = Number(form.travel_fee.replace(',', '.'));
    if (!form.name.trim() || !Number.isFinite(rate) || rate < 0 || !Number.isFinite(fee) || fee < 0) { setStatus({ text: 'Fyll i namn och giltiga belopp.', error: true }); return; }
    const loaded = admin.company as unknown as Record<typeof COMPANY_FIELDS[number], Json>;
    const changes = diffChanges(loaded, {
      name: form.name.trim(), signature: form.signature, reply_to_email: form.reply_to_email.trim() || null, hourly_rate_ex_vat: rate, travel_fee: fee,
    }, COMPANY_FIELDS);
    if (!Object.keys(changes).length) { setForm(null); return; }
    mutation.mutate(changes);
  };
  const field = (key: keyof CompanyForm, label: string, props: Record<string, unknown> = {}) =>
    <label className="field">{label}<input className="input sm" value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} {...props} /></label>;
  return <form onSubmit={submit} aria-label="Ändra företagsuppgifter" style={{ display: 'grid', gap: 8 }}>
    {field('name', 'Företagsnamn', { required: true, maxLength: 200 })}
    {field('reply_to_email', 'Svarsadress på offerter', { type: 'email', maxLength: 254 })}
    {field('hourly_rate_ex_vat', 'Timpris exkl. moms', { inputMode: 'decimal', required: true })}
    {field('travel_fee', 'Framkörning', { inputMode: 'decimal', required: true })}
    <label className="field">Signatur<textarea className="input" rows={4} maxLength={2000} value={form.signature} onChange={e => setForm({ ...form, signature: e.target.value })} /></label>
    <div className="row wrap" style={{ gap: 8 }}>
      <Btn type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Sparar…' : 'Spara hos kunden'}</Btn>
      <Btn variant="light" onClick={() => setForm(null)} disabled={mutation.isPending}>Avbryt</Btn>
    </div>
    <Status {...status} />
  </form>;
}

// ---- Price list ----------------------------------------------------------------------------------------------
type MomentForm = { name: string; unit: string; hours_per_unit: string; material_per_unit_ex_vat: string; role: string; rot_eligible: boolean; active: boolean };
const NEW_MOMENT: MomentForm = { name: '', unit: 'st', hours_per_unit: '1', material_per_unit_ex_vat: '0', role: 'elektriker', rot_eligible: true, active: true };
const momentForm = (m: SupportAdminMoment): MomentForm => ({ ...m, hours_per_unit: String(m.hours_per_unit), material_per_unit_ex_vat: String(m.material_per_unit_ex_vat) });

export function MomentsEditor({ companyId, admin }: { companyId: string; admin: SupportAdminView }) {
  const save = useServerFn(supportSaveMoment);
  const after = useAfterChange(companyId);
  const [editing, setEditing] = useState<{ id: string | null; form: MomentForm } | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean }>({ text: '' });
  const mutation = useMutation({
    mutationFn: (input: { momentId: string | null; changes: Record<string, unknown> }) => save({ data: { companyId, ...input } as never }),
    onSuccess: (_r, input) => { setEditing(null); setStatus({ text: input.momentId ? 'Momentet är ändrat.' : 'Momentet är tillagt.' }); after(); },
    onError: error => { setStatus({ text: supportErrorText(error), error: true }); after(error); },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const f = editing.form;
    const hours = Number(f.hours_per_unit.replace(',', '.')), material = Number(f.material_per_unit_ex_vat.replace(',', '.'));
    if (!f.name.trim() || !f.unit.trim() || !f.role.trim() || !Number.isFinite(hours) || hours < 0 || !Number.isFinite(material) || material < 0) {
      setStatus({ text: 'Fyll i namn, enhet, roll och giltiga tal.', error: true });
      return;
    }
    const edited = { name: f.name.trim(), unit: f.unit.trim(), hours_per_unit: hours, material_per_unit_ex_vat: material, role: f.role.trim(), rot_eligible: f.rot_eligible, active: f.active };
    if (editing.id === null) {
      mutation.mutate({ momentId: null, changes: Object.fromEntries(MOMENT_FIELDS.map(k => [k, { to: edited[k] }])) });
      return;
    }
    const loaded = admin.moments.find(m => m.id === editing.id);
    if (!loaded) return;
    const changes = diffChanges(loaded as unknown as Record<typeof MOMENT_FIELDS[number], Json>, edited, MOMENT_FIELDS);
    if (!Object.keys(changes).length) { setEditing(null); return; }
    mutation.mutate({ momentId: editing.id, changes });
  };

  const form = editing && <form onSubmit={submit} aria-label={editing.id ? 'Ändra moment' : 'Nytt moment'} className="mt8" style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))' }}>
    {(['name', 'unit', 'hours_per_unit', 'material_per_unit_ex_vat', 'role'] as const).map(key => <label key={key} className="field">{{ name: 'Namn', unit: 'Enhet', hours_per_unit: 'Timmar per enhet', material_per_unit_ex_vat: 'Material exkl. moms', role: 'Roll' }[key]}
      <input className="input sm" required value={editing.form[key]} inputMode={key === 'hours_per_unit' || key === 'material_per_unit_ex_vat' ? 'decimal' : undefined} onChange={e => setEditing({ ...editing, form: { ...editing.form, [key]: e.target.value } })} />
    </label>)}
    <label className="row small"><input type="checkbox" checked={editing.form.rot_eligible} onChange={e => setEditing({ ...editing, form: { ...editing.form, rot_eligible: e.target.checked } })} />ROT</label>
    <label className="row small"><input type="checkbox" checked={editing.form.active} onChange={e => setEditing({ ...editing, form: { ...editing.form, active: e.target.checked } })} />Aktiv</label>
    <div className="row wrap" style={{ gap: 8 }}>
      <Btn type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Sparar…' : 'Spara hos kunden'}</Btn>
      <Btn variant="light" onClick={() => setEditing(null)} disabled={mutation.isPending}>Avbryt</Btn>
    </div>
  </form>;

  return <div>
    <div className="row wrap" style={{ gap: 8 }}>
      <Btn variant="light" onClick={() => { setEditing({ id: null, form: NEW_MOMENT }); setStatus({ text: '' }); }} disabled={!admin.ready || Boolean(editing)}>Lägg till moment</Btn>
    </div>
    {editing?.id === null && form}
    <Status {...status} />
    {admin.moments.length ? <table className="small mt8" style={{ width: '100%' }} aria-label="Prislista">
      <thead><tr><th style={{ textAlign: 'left' }}>Moment</th><th>Enhet</th><th>Timmar/enhet</th><th>Material/enhet</th><th>Aktiv</th><th /></tr></thead>
      <tbody>{admin.moments.map(m => <tr key={m.id}>
        <td>{m.name}</td><td>{m.unit}</td><td>{m.hours_per_unit}</td><td>{m.material_per_unit_ex_vat}</td><td>{m.active ? 'Ja' : 'Nej'}</td>
        <td><Btn variant="light" onClick={() => { setEditing({ id: m.id, form: momentForm(m) }); setStatus({ text: '' }); }} disabled={!admin.ready || Boolean(editing)} aria-label={`Ändra ${m.name}`}>Ändra</Btn></td>
      </tr>)}</tbody>
    </table> : <p className="muted small mt8">Ingen prislista.</p>}
    {editing && editing.id !== null && form}
    <p className="muted small mt8">Moment tas inte bort härifrån; stäng av ett moment med Aktiv.</p>
  </div>;
}

// ---- Document library ----------------------------------------------------------------------------------------
type DocForm = { name: string; doc_type: DocType; description: string };

export function DocumentsEditor({ companyId, admin }: { companyId: string; admin: SupportAdminView }) {
  const prepare = useServerFn(supportPrepareDocument);
  const confirmUpload = useServerFn(supportConfirmDocument);
  const update = useServerFn(supportUpdateDocument);
  const remove = useServerFn(supportRemoveDocument);
  const after = useAfterChange(companyId);
  const [adding, setAdding] = useState<(DocForm & { file: File | null; acknowledged: boolean }) | null>(null);
  const [editing, setEditing] = useState<{ doc: SupportAdminDocument; form: DocForm } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean }>({ text: '' });
  const warning = documentWarning(admin.documentsAttached);
  const failed = (error: unknown) => { setStatus({ text: supportErrorText(error), error: true }); after(error); };

  const upload = useMutation({
    mutationFn: async (input: DocForm & { file: File }) => {
      const ticket = await prepare({ data: { companyId, fileName: input.file.name, type: input.file.type, size: input.file.size, docType: input.doc_type } });
      // The signed link allows exactly one upload to the path the server chose, for a short time.
      const body = new FormData();
      body.append('cacheControl', '3600');
      body.append('', input.file);
      const sent = await fetch(ticket.signedUrl, { method: 'PUT', body, headers: { 'x-upsert': 'false' } });
      if (!sent.ok) throw new Error('support:upload_failed: Filen kunde inte laddas upp.');
      return confirmUpload({ data: { companyId, uploadId: ticket.uploadId, fileName: input.file.name, name: input.name, docType: input.doc_type, description: input.description } });
    },
    onSuccess: () => { setAdding(null); setStatus({ text: 'Dokumentet är tillagt.' }); after(); },
    onError: failed,
  });
  const change = useMutation({
    mutationFn: (input: { documentId: string; changes: Record<string, unknown> }) => update({ data: { companyId, ...input } as never }),
    onSuccess: () => { setEditing(null); setStatus({ text: 'Dokumentet är ändrat.' }); after(); },
    onError: failed,
  });
  const drop = useMutation({
    mutationFn: (documentId: string) => remove({ data: { companyId, documentId } }),
    onSuccess: () => { setRemoving(null); setStatus({ text: 'Dokumentet är borttaget.' }); after(); },
    onError: error => { setRemoving(null); failed(error); },
  });
  const busy = upload.isPending || change.isPending || drop.isPending;

  const submitAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!adding) return;
    if (!adding.name.trim()) { setStatus({ text: 'Ge dokumentet ett namn.', error: true }); return; }
    if (!adding.file) { setStatus({ text: 'Välj en fil.', error: true }); return; }
    const problem = documentFileError(adding.file);
    if (problem) { setStatus({ text: problem, error: true }); return; }
    if (warning && !adding.acknowledged) { setStatus({ text: 'Bekräfta att dokumentet får bifogas i svar till kunder.', error: true }); return; }
    upload.mutate({ name: adding.name.trim(), doc_type: adding.doc_type, description: adding.description.trim(), file: adding.file });
  };
  const submitEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (!editing.form.name.trim()) { setStatus({ text: 'Ge dokumentet ett namn.', error: true }); return; }
    const loaded = editing.doc as unknown as Record<typeof DOCUMENT_FIELDS[number], Json>;
    const changes = diffChanges(loaded, { name: editing.form.name.trim(), doc_type: editing.form.doc_type, description: editing.form.description.trim() }, DOCUMENT_FIELDS);
    if (!Object.keys(changes).length) { setEditing(null); return; }
    change.mutate({ documentId: editing.doc.id, changes });
  };
  const typeSelect = (value: DocType, set: (t: DocType) => void) =>
    <label className="field">Typ<select className="input sm" value={value} onChange={e => set(e.target.value as DocType)}>{DOC_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>;

  return <div>
    {warning && <p className="small" role="note" style={{ padding: 8, borderRadius: 8, background: 'rgba(200,120,0,.1)' }}><strong>Observera:</strong> {warning}</p>}
    {!adding ? <Btn variant="light" onClick={() => { setAdding({ name: '', doc_type: 'forsakring', description: '', file: null, acknowledged: false }); setStatus({ text: '' }); }} disabled={!admin.ready || busy}>Lägg till dokument</Btn>
      : <form onSubmit={submitAdd} aria-label="Lägg till dokument" style={{ display: 'grid', gap: 8 }}>
        <label className="field">Namn<input className="input sm" required maxLength={120} value={adding.name} onChange={e => setAdding({ ...adding, name: e.target.value })} /></label>
        {typeSelect(adding.doc_type, t => setAdding({ ...adding, doc_type: t }))}
        <label className="field">Beskrivning<input className="input sm" maxLength={500} value={adding.description} onChange={e => setAdding({ ...adding, description: e.target.value })} /></label>
        <label className="field">Fil (PDF eller bild, högst 10 MB)<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={e => setAdding({ ...adding, file: e.target.files?.[0] ?? null })} /></label>
        {warning && <label className="row small"><input type="checkbox" checked={adding.acknowledged} onChange={e => setAdding({ ...adding, acknowledged: e.target.checked })} />Jag förstår att dokumentet kan bifogas i framtida svar till kunder.</label>}
        <div className="row wrap" style={{ gap: 8 }}>
          <Btn type="submit" disabled={busy}>{upload.isPending ? 'Laddar upp…' : 'Ladda upp hos kunden'}</Btn>
          <Btn variant="light" onClick={() => setAdding(null)} disabled={busy}>Avbryt</Btn>
        </div>
      </form>}
    <Status {...status} />
    {admin.documents.length ? <ul className="small mt8" aria-label="Dokument" style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
      {admin.documents.map(d => <li key={d.id}>
        {editing?.doc.id === d.id ? <form onSubmit={submitEdit} aria-label={`Ändra ${d.name}`} style={{ display: 'grid', gap: 8 }}>
          <label className="field">Namn<input className="input sm" required maxLength={120} value={editing.form.name} onChange={e => setEditing({ ...editing, form: { ...editing.form, name: e.target.value } })} /></label>
          {typeSelect(editing.form.doc_type, t => setEditing({ ...editing, form: { ...editing.form, doc_type: t } }))}
          <label className="field">Beskrivning<input className="input sm" maxLength={500} value={editing.form.description} onChange={e => setEditing({ ...editing, form: { ...editing.form, description: e.target.value } })} /></label>
          <div className="row wrap" style={{ gap: 8 }}>
            <Btn type="submit" disabled={busy}>{change.isPending ? 'Sparar…' : 'Spara hos kunden'}</Btn>
            <Btn variant="light" onClick={() => setEditing(null)} disabled={busy}>Avbryt</Btn>
          </div>
        </form> : <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
          <span><strong>{d.name}</strong> · {docTypeLabel(d.doc_type)} · {d.file_name} · {when(d.uploaded_at)}{d.description ? <span className="muted"> · {d.description}</span> : null}</span>
          <Btn variant="light" onClick={() => { setEditing({ doc: d, form: { name: d.name, doc_type: d.doc_type, description: d.description } }); setStatus({ text: '' }); }} disabled={!admin.ready || busy} aria-label={`Ändra ${d.name}`}>Ändra</Btn>
          {removing === d.id
            ? <><span>Ta bort hos kunden?</span><Btn onClick={() => drop.mutate(d.id)} disabled={busy}>Ja, ta bort</Btn><Btn variant="light" onClick={() => setRemoving(null)} disabled={busy}>Nej</Btn></>
            : <Btn variant="light" onClick={() => setRemoving(d.id)} disabled={!admin.ready || busy} aria-label={`Ta bort ${d.name}`}>Ta bort</Btn>}
        </div>}
      </li>)}
    </ul> : <p className="muted small mt8">Inga dokument.</p>}
    <p className="muted small mt8">Filerna öppnas inte i supportläget.</p>
  </div>;
}

export function SupportChanges({ admin }: { admin: SupportAdminView }) {
  if (!admin.changes.length) return null;
  return <Card>
    <Section id="support-changes" label="Ändringar i supportläget" count={admin.changes.length}>
      <ul className="small">{admin.changes.map((c, i) => <li key={i}>{when(c.createdAt)} · {OPERATION_TEXT[c.operation] ?? c.operation}{c.fields.length ? ` (${c.fields.join(', ')})` : ''}{c.byMe ? ' · du' : ''}</li>)}</ul>
    </Section>
  </Card>;
}

export function SupportAdminNotice({ admin }: { admin: SupportAdminView }) {
  return <NotReady admin={admin} />;
}
