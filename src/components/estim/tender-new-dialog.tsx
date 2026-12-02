import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { FileText, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { tenderSize } from '@/lib/tenders';
import type { TenderWorkspace } from './use-tender-workspace';

/** The "Nytt anbud" upload dialog; `trigger` is optional so another button can open it through setDialogOpen. */
export function NewTenderDialog({ w, trigger }: { w: TenderWorkspace; trigger?: ReactNode }) {
  const { show, busy, name, setName, files, setFiles, fileInput, watchHit, progress, message, save } = w;
  return <>
      <Dialog.Root open={show} onOpenChange={w.setDialogOpen}>
        {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
        <Dialog.Portal><Dialog.Overlay className="ov tender-overlay" /><Dialog.Content className="md tender-modal" aria-describedby="tender-formats" onEscapeKeyDown={e => { if (busy) e.preventDefault(); }} onPointerDownOutside={e => { if (busy) e.preventDefault(); }}>
          <div className="md-h"><Dialog.Title>Nytt anbud</Dialog.Title><Dialog.Close asChild><Button variant="prototype" className="xbtn" disabled={busy} aria-label="Stäng" title="Stäng"><X size={18} /></Button></Dialog.Close></div>
          <form onSubmit={e => void save(e)}>
            <div className="md-b col tender-form">
              <label className="field">Namn<input className="input" value={name} onChange={e => setName(e.target.value)} maxLength={160} required disabled={busy} placeholder="Anbudets namn" /></label>
              <div className="field"><span>Filer</span><input ref={fileInput} className="hide" aria-label="Välj filer" type="file" multiple accept=".pdf,.docx,.xlsx,.zip" disabled={busy} onChange={e => setFiles(Array.from(e.target.files ?? []))} /><Button type="button" variant="prototype" className="btn btn-ghost" disabled={busy} onClick={() => fileInput.current?.click()}><Upload size={16} />Välj filer</Button>{!files.length && <span className="small muted">Inga filer valda</span>}</div>
              <Dialog.Description id="tender-formats" className="small muted">PDF, DOCX, XLSX eller ZIP · Max 50 MB totalt, även efter uppackning.</Dialog.Description>
              {watchHit && <p className="small">Hittat anbud: {watchHit.buyer}{watchHit.deadline ? `, anbudstid ${watchHit.deadline}` : ''}. {watchHit.documents_url ? <>Ladda ner underlaget från <a href={watchHit.documents_url} target="_blank" rel="noopener noreferrer">annonsdatabasen</a> och välj filerna här.</> : 'Ladda ner underlaget från upphandlingens annonsdatabas och välj filerna här.'}</p>}
              {files.length > 0 && <ul className="tender-selected-files">{files.map((f, i) => <li key={`${f.name}-${i}`}><FileText size={16} /><span>{f.name}</span><span className="muted small">{tenderSize(f.size)}</span></li>)}</ul>}
              {progress && <p role="status" className="small">{progress}</p>}
              {message && <p role="alert" className="small">{message}</p>}
            </div>
            <div className="md-f"><Dialog.Close asChild><Button type="button" variant="prototype" className="btn btn-ghost btn-sm" disabled={busy}>Avbryt</Button></Dialog.Close><Button type="submit" variant="prototype" className="btn btn-primary btn-sm" disabled={busy || !name.trim() || !files.length}><Upload size={16} />{busy ? 'Laddar upp…' : 'Ladda upp'}</Button></div>
          </form>
        </Dialog.Content></Dialog.Portal>
      </Dialog.Root>
  </>;
}
