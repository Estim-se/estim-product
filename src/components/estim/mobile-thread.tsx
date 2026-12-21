import { useNewUi } from '@/lib/new-ui';
import { QuestionListBox } from './question-list-box';
import { PersonDraftBox } from './person-draft-box';
import { VisitPersonChoiceBox } from './visit-person-choice-box';
import { DraftTools } from './draft-tools';
import { useMemo } from 'react';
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
import { draftBoxes } from '@/lib/draft-boxes';
import { PriceGapBox } from './price-gap-box';
import { JobBankBox } from './job-bank-box';
import { PriceChoiceBox } from './price-choice-box';
import type { Draft } from '@/lib/estim-store';
import { GENERIC_WARNING, warningLines } from '@/lib/warning-text';
import { sendWithWarningsOn } from '@/lib/send-with-warnings';
import { PortalChoiceBox } from './portal-choice-box';
import { conversationTitle, hasWaitingChoice, WON_OPEN_TEXT, wonStaysOpen } from '@/lib/case-conversations';
import { CaseChoiceBoxes, CaseHistories, CaseLabels, CaseMessageMenu, ReplyingTo, caseTags, useCaseConversation } from './case-conversation';

/** The lines above the phone's "Godkänn och skicka" for a draft that waits for review and may be sent as it is. */
function phoneReviewLines(draft: Draft | undefined, real: boolean, reviewedMaySend: boolean): string[] {
  if (!real || !draft || !reviewedMaySend || !draft.review || draft.edited) return [];
  const lines = warningLines(draft.warn);
  return lines.length ? lines : [GENERIC_WARNING];
}

export function MobileThread({ thread: t }: { thread: Thread }) {
  const { state, actions } = useEstim();
  const newUi = useNewUi();
  const navigate = useNavigate();
  useThreadHistory(t.id);
  const workspace = useWorkspace();
  const real = workspace.mode === 'real';
  // CASES: conversation view across all cases in t's conversation; null while off for this channel.
  const conv = useCaseConversation(t, workspace);
  const rt = conv?.drafting ?? t;
  const draft = state.drafts[rt.id];
  const amount = rt.q ? calc(rt.q) : null;
  const company = workspace.data?.company?.name ?? '';
  const convMsgs = useMemo(() => (conv ? conv.messages.map(e => e.message) : t.msgs), [conv, t.msgs]);
  // Price box (PRICE_GAP_BOX): empty with the flag off, so the phone view is unchanged.
  // Job bank (JOB_BANK): empty with the flag off; it comes before the price box.
  // Price choice (QUOTE_KEEP_EDITS): empty with the flag off.
  // IP-H: one selector (src/lib/draft-boxes.ts); with PERSON_DRAFT_KEEP a box can stand above a person's text (overPerson).
  const boxes = real ? draftBoxes(workspace, rt, draft, convMsgs) : null;
  const jobAsk = boxes?.jobAsk ?? [], gap = boxes?.gap ?? [], choice = boxes?.choice ?? [];
  const overPerson = Boolean(boxes?.overPerson);
  const choiceWait = Boolean(conv && hasWaitingChoice(conv.cases));
  const tel = real ? telHref(t.phone) : null;
  const channel = (ch: string) => demo.channels[ch as keyof typeof demo.channels]?.[0] ?? '';
  const openCase = (id: string) => actions.mobileGo('thread', id);
  const openQuote = (id: string) => { actions.mobilePrice(id); void navigate({ to: '/' }); };
  const deliveryError = rt.deliveryError ?? t.deliveryError;
  const hideEmptyChoiceDraft = choiceWait && !draft?.text.trim() && !state.m.editing && gap.length === 0 && choice.length === 0;
  // SEND_WITH_WARNINGS: with the part on for the channel, "Godkänn och skicka" sends also a draft that waits for review,
  // so the person sees the lines to check. With the part off the
  // phone view shows nothing here, as before.
  const reviewLines = gap.length === 0 && choice.length === 0 && !hideEmptyChoiceDraft
    ? phoneReviewLines(draft, real, sendWithWarningsOn(workspace, rt.ch)) : [];
  return <div className="mapp"><div className="mtop"><Button variant="prototype" className="link small" onClick={() => actions.mobileGo('list')}><Icon name="back" /> Inkorg</Button><div className="row between mt8"><div className="grow"><h3 className="mobile-thread-name">{t.name}</h3><div className="xs muted mobile-channel"><Icon name={channelIcon(t.ch)} /> {channel(t.ch)} · {conv ? conversationTitle(conv.cases, rt) : t.job}</div></div>{real?(tel&&<Button asChild variant="prototype" className="xbtn"><a href={tel} aria-label={`Ring ${t.name}`} title={`Ring ${t.name}`}><Icon name="phone" /></a></Button>):<Button variant="prototype" className="xbtn" aria-label={`Ring ${t.name}`} title={`Ring ${t.name}`} onClick={() => actions.toast(`Ringer ${t.phone} (simulerat)`)}><Icon name="phone" /></Button>}</div></div>
    <div className="mobile-thread-body">
      {conv && <><CaseHistories view={conv} openId={t.id} /><CaseLabels view={conv} threads={state.threads} compact activeId={t.id} onSelectCase={openCase} onOpenQuote={openQuote} /></>}
      {conv ? conv.messages.filter(e => e.message.from !== 'sys').map((e, i) => {
        const m = e.message;
        const tags = caseTags(conv, e);
        return <div key={m.id ?? i} className={`mbub ${m.from === 'kund' ? 'in' : m.from === 'ai' ? 'ai' : 'out'}`}><div className="m"><span>{m.from === 'kund' ? e.thread.name.split(' ')[0] : m.from === 'ai' ? 'AI' : real ? company : 'Du'} · {m.sentAt ? <time dateTime={m.sentAt} title={formatFullSwedishDateTime(m.sentAt)}>{m.time}</time> : m.time}{real && m.auto && <> · skickat automatiskt</>}</span><CaseMessageMenu view={conv} entry={e} onSelectCase={openCase} /></div><div className="mobile-message-text">{m.text}</div>{tags && <div className="xs muted case-tags">{tags}</div>}{!!m.att?.length && <div className="xs mobile-message-att">📎 {m.att.join(', ')}</div>}{m.documents?.map(doc => <SentDocument key={doc.id} document={doc} />)}</div>;
      }) : t.msgs.filter(m => m.from !== 'sys').slice(-3).map((m, i) => <div key={i} className={`mbub ${m.from === 'kund' ? 'in' : m.from === 'ai' ? 'ai' : 'out'}`}><div className="m">{m.from === 'kund' ? t.name.split(' ')[0] : m.from === 'ai' ? 'AI' : real?company:'Du'} · {m.sentAt ? <time dateTime={m.sentAt} title={formatFullSwedishDateTime(m.sentAt)}>{m.time}</time> : m.time}{real&&m.auto&&<> · skickat automatiskt</>}</div><div className="mobile-message-text">{m.text}</div>{!!m.att?.length && <div className="xs mobile-message-att">📎 {m.att.join(', ')}</div>}{m.documents?.map(doc => <SentDocument key={doc.id} document={doc} />)}</div>)}
      {real && deliveryError && <div className="flag" role="alert">{deliveryError}</div>}
      {conv && !(newUi && real && draft) && <CaseChoiceBoxes view={conv} compact onSelectCase={openCase} />}
      {draft ? <><div className="mdraft"><div className="row between"><span className="ai-tag"><Icon name="spark" />{real?'Utkast':'AI-förslag'}</span><span className="xs muted">via {channel(draft.ch)}</span></div>
        {conv && <ReplyingTo view={conv} />}
        {real&&<PortalChoiceBox thread={rt} compact />}
        {newUi ? real&&<DraftTools thread={rt} priceWaits={jobAsk.length>0||gap.length>0} warnings={reviewLines} onSelectCase={openCase} /> : <>{real&&<PersonDraftBox thread={rt} compact />}{real&&<QuestionListBox thread={rt} compact />}{real&&<VisitPersonChoiceBox thread={rt} />}</>}
        {overPerson && (jobAsk.length>0 ? <JobBankBox threadId={rt.id} names={jobAsk} busy={Boolean(draft.busy)} compact channel={rt.ch} overPerson /> : gap.length>0 ? <PriceGapBox threadId={rt.id} names={gap} busy={Boolean(draft.busy)} compact channel={rt.ch} overPerson /> : <PriceChoiceBox threadId={rt.id} names={choice} busy={Boolean(draft.busy)} compact overPerson />)}
        {!overPerson && jobAsk.length>0 ? <JobBankBox threadId={rt.id} names={jobAsk} busy={Boolean(draft.busy)} compact channel={rt.ch} /> : !overPerson && gap.length>0 ? <PriceGapBox threadId={rt.id} names={gap} busy={Boolean(draft.busy)} compact channel={rt.ch} /> : !overPerson && choice.length>0 ? <PriceChoiceBox threadId={rt.id} names={choice} busy={Boolean(draft.busy)} compact /> : state.m.editing ? <textarea className="input mt8 mobile-draft-input" rows={9} aria-label="AI-förslag" value={draft.text} onChange={e => actions.editDraft(rt.id, e.target.value)} /> : !hideEmptyChoiceDraft && <div className="mt8" dangerouslySetInnerHTML={{ __html: paras(draft.text) }} />}
        {amount && rt.q && <div className="row between mt8 mobile-quote"><span className="xs muted">Offert #{rt.q.nr}</span><b>{kr(amount.betala)} <span className="xs muted">efter ROT</span></b></div>}
        {!!draft.att.length && <div className="xs muted mt8">📎 {draft.att.join(', ')}</div>}
        {!newUi && <>{reviewLines.length > 0 && <div className="flag"><Icon name="warn" /><span className="cmp-warn">{reviewLines.map(line => <span key={line} className="cmp-warn-line">{line}</span>)}</span></div>}</>}</div>
        {gap.length===0 && choice.length===0 && !hideEmptyChoiceDraft && <Button variant="prototype" className="mbtn" disabled={real&&draft.busy} onClick={() => actions.mobileApprove(rt.id)}><Icon name="send" /> Godkänn och skicka</Button>}
        <div className="mrow"><Button variant="prototype" className="mbtn sec" onClick={actions.mobileEdit}>{state.m.editing ? 'Klar' : 'Ändra text'}</Button>{rt.q && <Button variant="prototype" className="mbtn sec" onClick={() => openQuote(rt.id)}>Ändra pris</Button>}</div></> : <div className="cinfo">{real?(wonStaysOpen(workspace,rt)?WON_OPEN_TEXT:rt.waSent||rt.emailSent||rt.status==='skickad'?realDelivery(rt)[1]:'Inget väntar på dig i den här tråden.'):rt.status === 'vunnen' ? 'Jobbet är vunnet. Briefen ligger hos elektrikern.' : 'AI:n sköter tråden och säger till när du behövs.'}</div>}
    </div></div>;
}