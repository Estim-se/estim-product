import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { DOC_TYPES, docTypeLabel, documentFileError, documentPath, filterDocuments, type DocType, type DocTypeFilter } from '@/lib/documents';
import { formatAttachmentSize } from '@/lib/mail-attachments';
import { Icon } from './icon';
import { useWorkspace } from './workspace-provider';

type Doc = { id: string; name: string; doc_type: DocType; description: string; file_path: string; file_name: string; uploaded_at: string };
type Draft = { name: string; doc_type: DocType; description: string; file: File | null };
const empty: Draft = { name: '', doc_type: 'forsakring', description: '', file: null };
const DOC_PAGE = 25;
const docs = () => supabase.from('company_documents');
const bucket = () => supabase.storage.from('company-documents');

// Company document library (real mode only). Files live in a private bucket under
// <company_id>/. With "AI får bifoga dokument ur biblioteket" on, the AI may attach them to replies.
export function DocumentLibrary({ enabled = true }: { enabled?: boolean }) {
  const ws = useWorkspace();
  const cid = ws.data?.company?.id;
  const [list, setList] = useState<Doc[]>([]);
  const [addDraft, setAddDraft] = useState<Draft>(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState('');
  const [docType, setDocType] = useState<DocTypeFilter>('all');
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [addMsg, setAddMsg] = useState('');
  const [listMsg, setListMsg] = useState('');
  const addFileRef = useRef<HTMLInputElement>(null);
  const editFileRef = useRef<HTMLInputElement>(null);
  const loadedForRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    const r = await docs().select('*').order('uploaded_at', { ascending: false });
    if (!r.error) setList(r.data as Doc[]);
  }, []);
  useEffect(() => {
    if (!enabled || !cid || loadedForRef.current === cid) return;
    loadedForRef.current = cid;
    void load();
  }, [enabled, cid, load]);

  const resetAdd = () => { setAddDraft(empty); if (addFileRef.current) addFileRef.current.value = ''; };
  const clearAddFile = () => { setAddDraft(d => ({ ...d, file: null })); if (addFileRef.current) addFileRef.current.value = ''; };
  const closeEdit = () => { setEditing(null); setEditDraft(null); if (editFileRef.current) editFileRef.current.value = ''; };
  const clearEditFile = () => { setEditDraft(d => d ? { ...d, file: null } : d); if (editFileRef.current) editFileRef.current.value = ''; };

  async function persist(draft: Draft, current: Doc | undefined, onStatus: (text: string) => void) {
    if (!cid) return;
    if (!draft.name.trim()) return onStatus('Ge dokumentet ett namn.');
    if (!current && !draft.file) return onStatus('Välj en fil.');
    if (draft.file) { const err = documentFileError(draft.file); if (err) return onStatus(err); }
    setBusy(true); onStatus('');
    try {
      let stored: Pick<Doc, 'file_path' | 'file_name' | 'uploaded_at'> | undefined = current;
      if (draft.file) {
        const path = documentPath(cid, draft.file.name, crypto.randomUUID());
        const up = await bucket().upload(path, draft.file, { contentType: draft.file.type });
        if (up.error) throw up.error;
        stored = { file_path: path, file_name: draft.file.name, uploaded_at: new Date().toISOString() };
      }
      // A new document always has a file (checked above); this only narrows the type.
      if (!stored) throw new Error('Dokumentet saknar fil.');
      const { file_path, file_name, uploaded_at } = stored;
      const row = { name: draft.name.trim(), doc_type: draft.doc_type, description: draft.description.trim(), file_path, file_name, uploaded_at };
      const r = current ? await docs().update(row).eq('id', current.id).select().single() : await docs().insert(row).select().single();
      if (r.error) { if (draft.file) await bucket().remove([file_path]); throw r.error; }
      // Replaced file: remove the old original after the row points to the new one.
      if (current && draft.file && current.file_path !== file_path) await bucket().remove([current.file_path]);
      if (current) closeEdit(); else resetAdd();
      await load();
      onStatus(current ? 'Dokumentet är uppdaterat.' : 'Dokumentet är sparat.');
    } catch { onStatus('Dokumentet kunde inte sparas. Försök igen.'); }
    setBusy(false);
  }

  async function saveAdd(e: React.FormEvent) {
    e.preventDefault();
    await persist(addDraft, undefined, setAddMsg);
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    const current = list.find(d => d.id === editing);
    if (!current || !editDraft) return;
    await persist(editDraft, current, setListMsg);
  }

  function toggleEdit(d: Doc) {
    if (editing === d.id) { closeEdit(); return; }
    setEditing(d.id);
    setEditDraft({ name: d.name, doc_type: d.doc_type, description: d.description, file: null });
    setListMsg('');
  }

  async function remove(d: Doc) {
    if (!confirm(`Ta bort "${d.name}"?`)) return;
    setBusy(true);
    const r = await docs().delete().eq('id', d.id);
    if (r.error) setListMsg('Dokumentet kunde inte tas bort.');
    else { await bucket().remove([d.file_path]); if (editing === d.id) closeEdit(); await load(); setListMsg('Dokumentet är borttaget.'); }
    setBusy(false);
  }

  async function open(d: Doc) {
    if (openingId) return;
    setOpeningId(d.id);
    const w = window.open('', '_blank');
    try {
      const r = await bucket().createSignedUrl(d.file_path, 60);
      if (r.data?.signedUrl && w) w.location.href = r.data.signedUrl; else { w?.close(); setListMsg('Filen kunde inte öppnas.'); }
    } finally { setOpeningId(null); }
  }

  const filtered = filterDocuments(list, { query, docType });
  const isFiltered = Boolean(query.trim()) || docType !== 'all';
  const visibleDocs = showAll || isFiltered ? filtered : filtered.slice(0, DOC_PAGE);
  const hiddenCount = filtered.length - visibleDocs.length;

  return <div className="col settings-column settings-single-column">
    <div className="card">
      <h3>Lägg till dokument</h3>
      <div className="sub">Filer som kan bifogas i svar till kunder, t.ex. försäkringsbevis, F-skatt och certifikat. Du kan bifoga dem själv, och AI:n föreslår dem i svaren när kunden frågar efter dem (enligt ”När ska AI:n skicka detta?”). Bara ert företag ser filerna.</div>
      <form className="col mt16 doc-form" onSubmit={saveAdd}>
        <label className="field"><span>Namn</span><input className="input" value={addDraft.name} maxLength={120} onChange={e => setAddDraft({ ...addDraft, name: e.target.value })} placeholder="T.ex. Försäkringsbevis 2026" /></label>
        <label className="field"><span>Typ</span><select className="input" value={addDraft.doc_type} onChange={e => setAddDraft({ ...addDraft, doc_type: e.target.value as DocType })}>{DOC_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        <label className="field"><span>När ska AI:n skicka detta?</span><input className="input" value={addDraft.description} maxLength={500} onChange={e => setAddDraft({ ...addDraft, description: e.target.value })} placeholder="T.ex. när kunden frågar om försäkring" /></label>
        <div className="field">
          <span>Fil · PDF eller bild, max 10 MB</span>
          <input ref={addFileRef} type="file" className="sr-only" accept="application/pdf,image/*" aria-label="Välj fil" disabled={busy}
            onChange={e => { const file = e.target.files?.[0] ?? null; if (file) setAddDraft(d => ({ ...d, file })); }} />
          {addDraft.file && <div className="doc-file-chip">
            <Icon name="doc" />
            <span className="doc-file-name">{addDraft.file.name}</span>
            {formatAttachmentSize(addDraft.file.size) && <span className="doc-file-size">{formatAttachmentSize(addDraft.file.size)}</span>}
            <button type="button" className="doc-file-clear" aria-label={`Ta bort ${addDraft.file.name}`} title="Ta bort vald fil" disabled={busy} onClick={clearAddFile}><Icon name="x" /></button>
          </div>}
          <span className="row doc-file-actions">
            {addDraft.file ? (
              <button key="upload" className="btn btn-primary btn-sm" type="submit" disabled={busy}><Icon name="upload" />{busy ? 'Sparar…' : 'Ladda upp'}</button>
            ) : <>
              <button key="pick" className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => addFileRef.current?.click()}><Icon name="upload" />Välj fil</button>
              <span className="small muted">Ingen fil vald.</span>
            </>}
          </span>
        </div>
        {addMsg && <span className="small" role="status">{addMsg}</span>}
      </form>
    </div>

    {/* Bottom card: searchable and filterable list, matching Arbetsmoment under Priser. */}
    <div className="card v2-docs">
      <div className="row between wrap">
        <h3>Dokument</h3>
        {list.length > 0 && <span className="xs muted">{filtered.length === list.length ? `${list.length} st` : `${filtered.length} av ${list.length} st`}</span>}
      </div>
      <div className="sub">Uppladdade filer som du och AI:n kan bifoga i svar till kunder.</div>
      <div className="settings-filter-bar mt12">
        <label className="field">Sök dokument<input className="input" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Namn, filnamn eller när AI:n skickar" /></label>
        <div className="settings-filter-chips" role="group" aria-label="Filtrera på dokumenttyp">
          <button type="button" className={`fchip${docType === 'all' ? ' on' : ''}`} aria-pressed={docType === 'all'} onClick={() => setDocType('all')}>Alla</button>
          {DOC_TYPES.map(t => <button key={t.id} type="button" className={`fchip${docType === t.id ? ' on' : ''}`} aria-pressed={docType === t.id} onClick={() => setDocType(t.id)}>{t.label}</button>)}
        </div>
      </div>
      {listMsg && <p className="small mt12" role="status">{listMsg}</p>}
      {list.length > 0 && filtered.length > 0 && <>
        <div className="v2-doc-head" aria-hidden="true"><span>Namn</span><span>Typ</span><span>Uppladdad</span></div>
        <ul className="v2-moment-list" aria-label="Dokument">
          {visibleDocs.map(d => {
            const isOpen = editing === d.id;
            return <li key={d.id} className="v2-moment">
              <div className={`v2-doc-row${isOpen ? ' is-open' : ''}`}>
                <span className="v2-doc-main">
                  <span className="v2-doc-title"><Icon name="doc" /><button type="button" className="linkbtn" onClick={() => void open(d)}>{d.name}</button></span>
                  {d.description && <span className="xs muted">När: {d.description}</span>}
                  <span className="xs muted">{d.file_name}</span>
                </span>
                <span className="v2-doc-type"><span className="chip">{docTypeLabel(d.doc_type)}</span></span>
                <span className="v2-doc-date">{new Date(d.uploaded_at).toLocaleDateString('sv-SE')}</span>
                <span className="v2-doc-actions row">
                  <button type="button" className="btn btn-ghost btn-xs" aria-expanded={isOpen} disabled={busy} onClick={() => toggleEdit(d)}>Ändra</button>
                  <button type="button" className="btn btn-ghost btn-xs" disabled={busy} onClick={() => void remove(d)}>Ta bort</button>
                </span>
              </div>
              {isOpen && editDraft && <div className="v2-doc-edit">
                <form className="col doc-form" onSubmit={saveEdit}>
                  <label className="field"><span>Namn</span><input className="input" value={editDraft.name} maxLength={120} onChange={e => setEditDraft({ ...editDraft, name: e.target.value })} /></label>
                  <label className="field"><span>Typ</span><select className="input" value={editDraft.doc_type} onChange={e => setEditDraft({ ...editDraft, doc_type: e.target.value as DocType })}>{DOC_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
                  <label className="field"><span>När ska AI:n skicka detta?</span><input className="input" value={editDraft.description} maxLength={500} onChange={e => setEditDraft({ ...editDraft, description: e.target.value })} placeholder="T.ex. när kunden frågar om försäkring" /></label>
                  <div className="field">
                    <span>Byt fil (valfritt) · PDF eller bild, max 10 MB</span>
                    <input ref={editFileRef} type="file" className="sr-only" accept="application/pdf,image/*" aria-label="Byt fil" disabled={busy}
                      onChange={e => { const file = e.target.files?.[0] ?? null; if (file) setEditDraft(d => d ? { ...d, file } : d); }} />
                    {editDraft.file ? <div className="doc-file-chip">
                      <Icon name="doc" />
                      <span className="doc-file-name">{editDraft.file.name}</span>
                      {formatAttachmentSize(editDraft.file.size) && <span className="doc-file-size">{formatAttachmentSize(editDraft.file.size)}</span>}
                      <button type="button" className="doc-file-clear" aria-label={`Ta bort ${editDraft.file.name}`} title="Ta bort vald fil" disabled={busy} onClick={clearEditFile}><Icon name="x" /></button>
                    </div> : <span className="row doc-file-actions">
                      <button className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => editFileRef.current?.click()}><Icon name="upload" />Välj fil</button>
                      <span className="small muted">Ingen fil vald.</span>
                    </span>}
                  </div>
                  <span className="row">
                    <button className="btn btn-primary btn-sm" type="submit" disabled={busy}>{busy ? 'Sparar…' : 'Spara ändringar'}</button>
                    <button className="btn btn-ghost btn-sm" type="button" onClick={closeEdit}>Avbryt</button>
                  </span>
                </form>
              </div>}
            </li>;
          })}
        </ul>
        {hiddenCount > 0 && <button type="button" className="btn btn-ghost btn-sm mt12" onClick={() => setShowAll(true)}>Visa alla ({hiddenCount} till)</button>}
        {showAll && !isFiltered && list.length > DOC_PAGE && <button type="button" className="btn btn-ghost btn-sm mt12" onClick={() => setShowAll(false)}>Visa färre</button>}
      </>}
      {list.length > 0 && filtered.length === 0 && <div className="row between wrap mt12">
        <p className="small muted" role="status">Inga dokument matchar filtret.</p>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => { setQuery(''); setDocType('all'); }}>Rensa filter</button>
      </div>}
      {list.length === 0 && <p className="small muted mt12">Inga dokument uppladdade än.</p>}
    </div>
  </div>;
}
