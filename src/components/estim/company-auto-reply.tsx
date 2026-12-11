import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { AUTO_REPLY_TEXTS } from '@/lib/channel-autoreply';
import { isOwnerRole } from '@/lib/owner-ai-settings';
import { InfoNote } from './info-note';
import { useWorkspace } from './workspace-provider';

// Saves immediately; embedded inside the AI permissions card on the settings page.
export function CompanyAutoReply({ embedded = false }: { embedded?: boolean }) {
  const workspace = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const serverEnabled = workspace.data?.company?.whatsapp_auto_reply ?? false;
  const enabled = optimistic ?? serverEnabled;
  // Only an owner switches automatic replies; the server and the database refuse everyone else.
  const locked = workspace.mode === 'real' && !isOwnerRole(workspace.data?.role);
  async function toggle() {
    if (locked) return;
    const next = !serverEnabled;
    setBusy(true); setOptimistic(next); setError('');
    try {
      await workspace.mutate({ kind: 'whatsapp-auto', enabled: next });
      await workspace.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Ändringen kunde inte sparas. Försök igen.'); }
    finally { setOptimistic(null); setBusy(false); }
  }
  const row = <><div className="kop"><div className="grow"><div className="flex items-center gap-2"><b>AI svarar själv på alla WhatsApp-meddelanden</b><InfoNote align="start" label="Mer om AI som svarar själv på WhatsApp"><p>{AUTO_REPLY_TEXTS.whatsapp.toggleInfo}</p></InfoNote></div></div><Button type="button" variant="prototype" role="switch" aria-label="AI svarar själv på alla WhatsApp-meddelanden" aria-checked={enabled} disabled={busy||locked||!workspace.data?.company} title={locked?AUTO_REPLY_TEXTS.askOwner:undefined} className={`toggle ${enabled?'on':''} ${locked?'opacity-50':''}`} onClick={()=>void toggle()}/></div>{locked&&<p className="small muted">{AUTO_REPLY_TEXTS.askOwner}</p>}{error&&<div className="flag" role="alert">{error}</div>}</>;
  return embedded ? row : <section className="card">{row}</section>;
}