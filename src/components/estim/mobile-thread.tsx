import { useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { channelIcon, type Thread } from '@/data/inbox';
import demo from '@/data/demo.json';
import { calc, kr, paras } from '@/lib/quote';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { useThreadHistory } from './thread-history-hook';
import { SentDocument } from './sent-document';
import { realDelivery, telHref } from '@/lib/real-presentation';
import { formatFullSwedishDateTime } from '@/lib/format-time';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { priceGapVisible } from '@/lib/price-gap';
import { PriceGapBox } from './price-gap-box';
import { priceChoiceVisible } from '@/lib/price-choice';
import { PriceChoiceBox } from './price-choice-box';
import { PortalChoiceBox } from './portal-choice-box';
import { PersonDraftBox } from './person-draft-box';
import { QuestionListBox } from './question-list-box';

export function MobileThread({ thread: t }: { thread: Thread }) {
  const { state, actions } = useEstim();
  const navigate = useNavigate();
  useThreadHistory(t.id);
  const draft = state.drafts[t.id];
  const amount = t.q ? calc(t.q) : null;
  const workspace=useWorkspace();
  const real=workspace.mode==='real';
  const company=workspace.data?.company?.name??'';
  // Price box (PRICE_GAP_BOX): empty with the flag off, so the phone view is unchanged.
  const gap=real&&canUseAiDraft(t.msgs)?priceGapVisible(workspace.data?.priceGapChannels,t.ch,draft):[];
  // Price choice (QUOTE_KEEP_EDITS): empty with the flag off.
  const choice=real&&canUseAiDraft(t.msgs)&&!gap.length?priceChoiceVisible(workspace.data?.quoteKeepEditsChannels,t.ch,draft):[];
  const tel=real?telHref(t.phone):null;
  const channel = (ch: string) => demo.channels[ch as keyof typeof demo.channels]?.[0] ?? '';
  return <div className="mapp"><div className="mtop"><Button variant="prototype" className="link small" onClick={() => actions.mobileGo('list')}><Icon name="back" /> Inkorg</Button><div className="row between mt8"><div className="grow"><h3 className="mobile-thread-name">{t.name}</h3><div className="xs muted mobile-channel"><Icon name={channelIcon(t.ch)} /> {channel(t.ch)} · {t.job}</div></div>{real?(tel&&<Button asChild variant="prototype" className="xbtn"><a href={tel} aria-label={`Ring ${t.name}`} title={`Ring ${t.name}`}><Icon name="phone" /></a></Button>):<Button variant="prototype" className="xbtn" aria-label={`Ring ${t.name}`} title={`Ring ${t.name}`} onClick={() => actions.toast(`Ringer ${t.phone} (simulerat)`)}><Icon name="phone" /></Button>}</div></div>
    <div className="mobile-thread-body">{t.msgs.filter(m => m.from !== 'sys').slice(-3).map((m, i) => <div key={i} className={`mbub ${m.from === 'kund' ? 'in' : m.from === 'ai' ? 'ai' : 'out'}`}><div className="m">{m.from === 'kund' ? t.name.split(' ')[0] : m.from === 'ai' ? 'AI' : real?company:'Du'} · {m.sentAt ? <time dateTime={m.sentAt} title={formatFullSwedishDateTime(m.sentAt)}>{m.time}</time> : m.time}{real&&m.auto&&<> · skickat automatiskt</>}</div><div className="mobile-message-text">{m.text}</div>{!!m.att?.length && <div className="xs mobile-message-att">📎 {m.att.join(', ')}</div>}{m.documents?.map(doc => <SentDocument key={doc.id} document={doc} />)}</div>)}
      {real&&t.deliveryError&&<div className="flag" role="alert">{t.deliveryError}</div>}{draft ? <><div className="mdraft"><div className="row between"><span className="ai-tag"><Icon name="spark" />{real?'Utkast':'AI-förslag'}</span><span className="xs muted">via {channel(draft.ch)}</span></div>
        {real&&<PortalChoiceBox thread={t} compact />}
        {real&&<PersonDraftBox thread={t} compact />}
        {real&&<QuestionListBox thread={t} compact />}
        {gap.length>0 ? <PriceGapBox threadId={t.id} names={gap} busy={Boolean(draft.busy)} compact channel={t.ch} /> : choice.length>0 ? <PriceChoiceBox threadId={t.id} names={choice} busy={Boolean(draft.busy)} compact /> : state.m.editing ? <textarea className="input mt8 mobile-draft-input" rows={9} aria-label="AI-förslag" value={draft.text} onChange={e => actions.editDraft(t.id, e.target.value)} /> : <div className="mt8" dangerouslySetInnerHTML={{ __html: paras(draft.text) }} />}
        {amount && t.q && <div className="row between mt8 mobile-quote"><span className="xs muted">Offert #{t.q.nr}</span><b>{kr(amount.betala)} <span className="xs muted">efter ROT</span></b></div>}
        {!!draft.att.length && <div className="xs muted mt8">📎 {draft.att.join(', ')}</div>}</div>
        {gap.length===0 && choice.length===0 && <Button variant="prototype" className="mbtn" disabled={real&&draft.busy} onClick={() => actions.mobileApprove(t.id)}><Icon name="send" /> Godkänn och skicka</Button>}
        <div className="mrow"><Button variant="prototype" className="mbtn sec" onClick={actions.mobileEdit}>{state.m.editing ? 'Klar' : 'Ändra text'}</Button>{t.q && <Button variant="prototype" className="mbtn sec" onClick={() => { actions.mobilePrice(t.id); void navigate({ to: '/' }); }}>Ändra pris</Button>}</div></> : <div className="cinfo">{real?(t.waSent||t.emailSent||t.status==='skickad'?realDelivery(t)[1]:'Inget väntar på dig i den här tråden.'):t.status === 'vunnen' ? 'Jobbet är vunnet. Briefen ligger hos elektrikern.' : 'AI:n sköter tråden och säger till när du behövs.'}</div>}
    </div></div>;
}