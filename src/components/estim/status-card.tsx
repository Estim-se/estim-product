import type { Thread } from '@/data/inbox';
import { Button } from '@/components/ui/button';
import { Icon } from './icon';
import { Brief } from './brief';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { realDelivery } from '@/lib/real-presentation';
import { useNewUi } from '@/lib/new-ui';
import { featurePartVisible } from '@/lib/feature-flag';
import { WON_OPEN_TEXT, wonStaysOpen } from '@/lib/case-conversations';

export function StatusCard({ thread: t }: { thread: Thread }) {
  const { actions } = useEstim();
  const workspace=useWorkspace();
  const newUi=useNewUi();
  // LOOK_FIXES part draft_loading (plan item 26): the loading sits in a box with the draft's height, so the page does
  // not jump when the small row is replaced by the draft.
  if(workspace.mode==='real'&&t.status==='analys'&&featurePartVisible(workspace,'LOOK_FIXES','draft_loading'))return <div className="statuscard statuscard-draft" role="status" aria-busy="true"><b className="statuscard-draft-title">Svarsutkast</b><div className="statuscard-draft-box"><span className="spin" /><span>AI läser och skriver…</span></div><div className="small muted">Inget skickas utan ditt godkännande</div></div>;
  if(workspace.mode==='real'&&t.status==='analys')return <div className="statuscard"><div className="row"><span className="spin" /><div><b>AI läser och skriver…</b><div className="small muted">Inget skickas utan ditt godkännande</div></div></div></div>;
  if(workspace.mode==='real'&&t.deliveryError)return <div className="statuscard" role="alert"><b>{t.deliveryError}</b></div>;
  // The handover brief is demo-only; real won threads get the plain card. CASES covering the channel: questions stay in
  // the case and changes become add-ons, so nothing is locked (src/lib/case-conversations.ts).
  if(workspace.mode==='real'&&wonStaysOpen(workspace,t))return <div className="statuscard"><div><b>Vunnet jobb</b><div className="small muted">{WON_OPEN_TEXT}</div></div></div>;
  if(workspace.mode==='real'&&t.status==='vunnen')return <div className="statuscard"><div><b>Vunnet jobb</b><div className="small muted">Detta jobb är markerat som vunnet. Nya meddelanden från kunden startar en ny förfrågan.</div></div></div>;
  // New look: a confirmed send is announced by the toast; the history shows delivery state.
  if(workspace.mode==='real'&&t.status==='skickad'&&newUi)return null;
  if(workspace.mode==='real'&&t.status==='skickad'){const [title,sub]=realDelivery(t);return <div className="statuscard"><div><b>{title}</b><div className="small muted">{sub}</div></div></div>;}
  if(workspace.mode==='real')return <div className="statuscard"><div><b>Ingen aktivitet</b><div className="small muted">Inget väntar på dig i den här tråden.</div></div></div>;
  const first = t.name.split(' ')[0];
  if (t.status === 'vunnen') return <Brief thread={t} />;
  if (t.status === 'analys') return <div className="statuscard"><div className="row"><span className="spin" /><div><b>AI läser och skriver…</b><div className="small muted">Autopilot: följdfrågor skickas direkt</div></div></div></div>;
  if (t.status === 'ai') return <div className="statuscard"><div className="row"><span className="chi sm lime-icon"><Icon name="spark" /></span><div><b>AI väntar på svar från {first}</b><div className="small muted">När kunden svarar skriver AI:n nästa steg{t.autopilot ? ' och skickar om det inte gäller pris' : ' åt dig'}</div></div></div></div>;
  if (t.status === 'skickad') return <div className="statuscard"><div className="row"><span className="chi sm"><Icon name={t.opened ? 'eye' : 'send'} /></span><div><b>{t.opened ? `${first} har öppnat offerten` : 'Skickat'}</b><div className="small muted">AI följer upp om inget händer på två dagar</div></div></div><Button variant="prototype" className="btn btn-ghost btn-sm" onClick={() => actions.openCustomer(t.id)}><Icon name="mobile" />Se kundens vy</Button></div>;
  if (t.status === 'bokat') return <div className="statuscard"><div className="row"><span className="chi sm booked-icon"><Icon name="cal" /></span><div><b>Platsbesök tor 26/11 kl 07.30</b><div className="small muted">AI:n påminner {first} kvällen innan. Efter besöket pratar du in anteckningar, så skriver AI:n offerten.</div></div></div><Button variant="prototype" className="btn btn-ghost btn-sm" onClick={() => actions.toast('Spela in röstanteckning från besöket (simulerat)')}><Icon name="mobile" />Anteckningar från besöket</Button></div>;
  return null;
}