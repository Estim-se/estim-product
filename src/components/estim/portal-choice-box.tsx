import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Thread } from '@/data/inbox';
import {
  keepPortalChoice, keptPortalChoice, portalChoiceBox, portalChoiceNote, portalChoiceOn, portalChoiceText, refusalText,
  type QuoteSaveRefusal,
} from '@/lib/portal-choice';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';

/**
 * Kundens val i portalen (flag PORTAL_CHOICE_VERSION, per thread channel): shown above the draft when the customer
 * accepted (or went ahead with) the sent version with other owners or add-on than the version saved since. "Ta med i
 * offerten" saves the customer's choice into that version through the checked save; "Behåll mina ändringar" hides the
 * box for this decision. The draft's text is never changed. Renders nothing with the flag off.
 */
export function PortalChoiceBox({ thread, compact = false }: { thread: Thread; compact?: boolean }) {
  const workspace = useWorkspace();
  const { state, actions } = useEstim();
  const data = workspace.mode === 'real' ? workspace.data : null;
  const on = portalChoiceOn(data, thread.ch);
  const info = on
    ? portalChoiceBox(data?.portalChoices?.find(s => s.threadId === thread.id), data?.quotes.find(q => q.thread_id === thread.id))
    : null;
  const key = info?.key ?? '';
  const [kept, setKept] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [refusal, setRefusal] = useState<QuoteSaveRefusal | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { setRefusal(null); setError(''); }, [key]);
  if (!info || kept === key || keptPortalChoice(key)) return null;
  const busy = working || Boolean(state.drafts[thread.id]?.busy);

  const run = (step: () => Promise<QuoteSaveRefusal | null>) => {
    if (busy) return;
    setWorking(true); setError(''); setRefusal(null);
    void step()
      .then(refused => {
        if (refused) setRefusal(refused);
        else actions.toast('Kundens val är sparat i offerten. Svarsutkastet är oförändrat.');
      })
      .catch(() => setError('Offerten kunde inte sparas. Försök igen.'))
      .finally(() => setWorking(false));
  };

  return <section className={`price-gap portal-choice${compact ? ' price-gap-compact' : ''}`} aria-label="Kundens val i portalen" aria-busy={busy}>
    <div className="price-gap-head"><Icon name="warn" /><span><b>{portalChoiceText(info)}</b><span className="xs muted">{portalChoiceNote(info)}</span></span></div>
    {refusal && <div className="small price-gap-error" role="alert"><p>{refusalText(refusal)}</p>
      <Button variant="prototype" className="btn btn-ghost btn-sm mt4" disabled={busy} onClick={() => run(() => workspace.realStore.retryPortalChoice(thread.id))}>Ladda om och försök igen</Button></div>}
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
    <div className="price-gap-foot">
      <Button variant="prototype" className="btn btn-primary btn-sm" disabled={busy} onClick={() => run(() => workspace.realStore.applyPortalChoice(thread.id))}>{working ? 'Sparar…' : 'Ta med i offerten'}</Button>
      <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { keepPortalChoice(key); setKept(key); }}>Behåll mina ändringar</Button>
      {working && <span className="spin" role="status" aria-label="Arbetar" />}
    </div>
    <p className="xs muted price-choice-note">Ta med i offerten sparar kundens val som en ny version. Svarsutkastet ändras inte och inget skickas till kunden.</p>
  </section>;
}
