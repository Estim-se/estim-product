import { QuestionListBox } from './question-list-box';
import { PersonDraftBox } from './person-draft-box';
import { VisitPersonChoiceBox } from './visit-person-choice-box';
import { DraftTools } from './draft-tools';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { PRISFORM_REDRAFT_TEXT, estimateLeftInDraft } from '@/lib/prisform-redraft';
import { featureVisible, featurePartVisible } from '@/lib/feature-flag';
import demo from '@/data/demo.json';
import { channelIcon, type Thread } from '@/data/inbox';
import type { DraftVariant } from '@/lib/drafts';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { DOCS as docs } from '@/data/prototype-pages';
import { useWorkspace } from './workspace-provider';
import { canSendDraft } from '@/lib/can-send-draft';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { WaWindowNote, SendHelp } from './wa-window-note';
import { useNewUi } from '@/lib/new-ui';
import { AttachedQuoteCard } from './v2/attached-quote-card';
import { DraftAttachmentsPanel, DraftAttachmentsProvider } from './draft-attachments';
import { useDraftAttachMenu } from './draft-attachments-context';
import { priceGapVisible, withoutPriceGap } from '@/lib/price-gap';
import { PriceGapBox } from './price-gap-box';
import { CaseChoiceBoxes, ReplyingTo, choiceWarnings, replyingInBoxOn, useCaseConversation } from './case-conversation';
import { priceBeforeJobOn } from '@/lib/price-before-job';
import { JobBankBox } from './job-bank-box';
import { jobAskVisible, withoutJobAsk } from '@/lib/job-bank';
import { priceChoiceVisible, withoutPriceChoice } from '@/lib/price-choice';
import { PriceChoiceBox } from './price-choice-box';
import { PortalChoiceBox } from './portal-choice-box';
import { GENERIC_WARNING, REVIEW_NOTE, warningLines } from '@/lib/warning-text';
import { sendWithWarningsOn } from '@/lib/send-with-warnings';

const variants: [DraftVariant, string][] = [['std', 'AI-förslag'], ['kort', 'Kortare'], ['formell', 'Mer formell']];
/** `embedded`: inside Hem's review, which owns the heading and the send button; it hands its Klar and Skicka in as
 * `footer`, drawn at the end of the button row (beside the channel choice) inside the box. Its own send button says
 * "Skicka" and sends with one tap (plan item 3). */
export function Composer({ thread: t, embedded = false, footer }: { thread: Thread; embedded?: boolean; footer?: ReactNode }) {
  const newUi = useNewUi();
  const { state, actions } = useEstim();
  const d = state.drafts[t.id];
  const workspace=useWorkspace();
  const real=workspace.mode==='real';
  const textarea = useRef<HTMLTextAreaElement>(null);
  // New look: the reply panel can be folded down while reading the conversation.
  const [collapsed, setCollapsed] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  useEffect(() => { setCollapsed(false); setWhyOpen(false); }, [t.id]);
  // The textarea exists only with a draft; the observer attaches when it appears.
  const hasDraft = Boolean(d);
  // Resize on text changes without tearing down ResizeObserver on every keystroke.
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    if (newUi) { el.style.removeProperty('height'); return; }
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [d?.text, newUi]);
  useEffect(() => {
    const el = textarea.current;
    if (newUi || !el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight + 2}px`;
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [t.id, hasDraft, newUi]);
  // A message started in the empty box continues here with the cursor kept at the end.
  const manualStart = Boolean(d?.manual);
  useEffect(() => {
    const el = textarea.current;
    if (!manualStart || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [manualStart]);
  // LOOK_FIXES part replying_in_box: with several jobs in the conversation, "Svarar på: …" stands in the box, under the AI's summary row and above the text.
  const caseView = useCaseConversation(t);
  if (!d) return null;
  const needsSenderApproval = real && Boolean(t.pendingSender) && d.ch === 'email';
  const draftDocIds = real && (d.ch === 'wa' || d.ch === 'email') ? workspace.data?.drafts.find(row => row.thread_id === t.id)?.document_ids : null;
  const note = d.ch === 'wa' ? (t.waWin ? 'Fritt svar: kunden skrev i WhatsApp nyss' : 'Utanför 24 h: skickas som godkänd mall med länk') : d.ch === 'sms' && d.text.length > 300 ? 'Lång text: SMS:et skickas med länk till hela svaret' : '';
  // SMS sending is not offered; demo drafts already on SMS keep their pill.
  const sendChannels = (['email', 'sms', 'wa'] as const).filter(ch => ch !== 'sms' || (!real && d.ch === 'sms'));
  const folded = newUi && collapsed;
  const aiAllowed = canUseAiDraft(t.msgs);
  // SEND_WITH_WARNINGS: with the part on for the conversation's channel, a draft that waits for review does not lock the button.
  const reviewedMaySend = sendWithWarningsOn(workspace, t.ch);
  const gate = canSendDraft(t, d, real, reviewedMaySend);
  // Price box (PRICE_GAP_BOX): the names write-reply saved as "Pris saknas"; empty with the flag off, so nothing changes.
  // Job bank (JOB_BANK): the names write-reply saved as "Gör ni detta"; empty with the flag off. It comes before the price box.
  const jobAsk = real && aiAllowed ? jobAskVisible(workspace, t.ch, d) : [];
  const gap = real && aiAllowed && !jobAsk.length ? priceGapVisible(workspace.data?.priceGapChannels, t.ch, d) : [];
  // Price choice (QUOTE_KEEP_EDITS): the names write-reply saved as "Välj pris"; empty with the flag off.
  const choice = real && aiAllowed && !gap.length ? priceChoiceVisible(workspace.data?.quoteKeepEditsChannels, t.ch, d) : [];
  const hasGap = jobAsk.length > 0 || gap.length > 0 || choice.length > 0;
  const replyingInBox = replyingInBoxOn(workspace, newUi) && !embedded;
  // PRICE_BEFORE_NEW_JOB: while the price box or "Gör ni detta?" waits, the reply's own controls (attach, AI-förslag,
  // channel, Skicka) wait too, so nothing starts a new draft before the price is answered.
  const priceLocks = (jobAsk.length > 0 || gap.length > 0) && priceBeforeJobOn(workspace, t.ch);
  // IP-H (IR 6): with CASES, the new-job choice's own line leaves the warnings whenever the conversation presents the choice.
  const boxWarn = jobAsk.length ? withoutJobAsk(d.warn) : gap.length ? withoutPriceGap(d.warn) : choice.length ? withoutPriceChoice(d.warn) : d.warn ?? [];
  const reviewWarn = choiceWarnings(caseView, boxWarn);
  // A draft held for review whose only line was the choice's still says why (as Hem does), so Skicka's reason has a line.
  const reviewShown = reviewWarn.length > 0 || boxWarn.length > reviewWarn.length;
  // Shown to the person in plain Swedish, one per line (src/lib/warning-text.ts); the saved texts stay as they are.
  const reviewLines = warningLines(reviewWarn);
  const showWaWarning = d.ch === 'wa' && !t.waWin && Boolean(t.phone && t.phone !== '—');
  const hasAttachments = Boolean(t.q) || (!real && docs.length > 0);
  const title = d.manual ? 'Nytt meddelande' : real ? 'Svarsutkast' : 'AI-förslag till svar';
  const quoteAttIndex = d.att.findIndex(a => a.startsWith('Offert'));
  const hasQuoteCard = Boolean(newUi && t.q && quoteAttIndex >= 0);
  const otherAtts = d.att.map((label, index) => ({ label, index })).filter(({ index }) => !(hasQuoteCard && index === quoteAttIndex));
  // The Bifoga menu: the quote (and demo documents) plus, with manual attachments on, Dokument and Ladda upp.
  const ownItems = <>
    {t.q && <DropdownMenuItem onSelect={() => actions.addAtt(t.id, `Offert #${t.q!.nr}`)}><Icon name="offert" />Offert #{t.q.nr}</DropdownMenuItem>}
    {!real && docs.map(doc => <DropdownMenuItem key={doc} onSelect={() => actions.addAtt(t.id, doc)}><Icon name="clip" />{doc}</DropdownMenuItem>)}
  </>;
  const channelPills = <div className="chpills" role="group" aria-label="Skicka via">{!newUi && <span className="xs muted b">Skicka via</span>}{sendChannels.map(ch => { const why = real && ch === 'sms' ? 'SMS-utskick är inte kopplat' : ch === 'email' && t.email === '—' ? 'Kunden har ingen e-postadress' : ch !== 'email' && t.phone === '—' ? (ch === 'wa' ? 'Kunden har inget telefonnummer för WhatsApp' : 'Kunden har inget telefonnummer') : undefined; return <span key={ch} className="chpill-wrap" title={why}><Button variant="prototype" className={`chpill ${d.ch === ch ? 'on' : ''}${newUi && ch === 'wa' && showWaWarning && !why ? ' chpill-warning' : ''}`} aria-pressed={d.ch === ch} disabled={!!why || Boolean(real && d.busy)} onClick={() => actions.setCh(t.id, ch)}><Icon name={channelIcon(ch)} />{demo.channels[ch][0]}</Button></span>; })}</div>;
  return <DraftAttachmentsProvider threadId={t.id} channel={d.ch} disabled={Boolean(real && (d.busy || d.sending))}><div className={`composer${state.hl === 'composer' ? ' hl' : ''}${folded ? ' cmp-folded' : ''}${featurePartVisible(workspace, 'LOOK_FIXES', 'draft_height') ? ' cmp-fit' : ''}${featureVisible(workspace, 'INBOX_READABLE') ? ' cmp-readable' : ''}`} data-hl="composer">
    {newUi && !embedded && <button type="button" className="cmp-grip" aria-expanded={!collapsed} aria-label={collapsed ? 'Visa svaret' : 'Minimera svaret'} onClick={() => setCollapsed(c => !c)}><b className="cmp-grip-title">{d?.manual ? 'Nytt meddelande' : real ? 'Svarsutkast' : 'AI-förslag till svar'}</b><svg viewBox="0 0 40 12" aria-hidden="true"><path d={collapsed ? 'M4 10 L20 2 L36 10' : 'M4 2 L20 10 L36 2'} /></svg></button>}
    {real&&t.deliveryError&&<div className="flag" role="alert"><Icon name="warn" /><span>{t.deliveryError}</span></div>}
    {!embedded && <div className="cmp-h"><div className="row suggestion-heading"><span className="chi sm lime-icon"><Icon name="spark" /></span><div><b>{title}</b>{!folded && !d.manual && t.why && (newUi ? <button type="button" className={`cmp-why-toggle${whyOpen ? ' is-open' : ''}`} aria-expanded={whyOpen} onClick={() => setWhyOpen(o => !o)}><span className="why mt4">{t.why}</span><span className="cmp-why-chev" aria-hidden="true"><Icon name="chev" /></span></button> : <div className="why mt4">{t.why}</div>)}{folded && d.text.trim() && <div className="cmp-peek">{d.text.trim()}</div>}</div></div>{!folded && !d.manual && !(d.own && featureVisible(workspace, 'OWN_DRAFT_NO_LABEL')) && <span className={`chip ${t.autopilot ? 'chip-line' : 'chip-lime'}`}>{t.autopilot&&!real ? <><Icon name="tid" />Skickas själv kl 16:00</> : 'Väntar på dig'}</span>}{folded && <SendHelp whatsapp={Boolean(gate.note) && !d?.busy && !d?.sending} reason={!gate.ok ? gate.reason : undefined}><Button variant="prototype" className="btn btn-primary btn-sm confirm-send" disabled={!gate.ok} aria-describedby={gate.reason ? `send-why-${t.id}` : undefined} onClick={() => actions.send(t.id)}>{d.sending ? 'Skickar…' : 'Skicka'}</Button>{gate.reason && <span id={`send-why-${t.id}`} className="send-why" role="tooltip">{gate.reason}</span>}</SendHelp>}</div>}
    {replyingInBox && !folded && caseView && <ReplyingTo view={caseView} />}
    {/* IP-H (IR 6): folded, the draft row is not drawn, so an open new-job choice shows here instead of nowhere. */}
    {folded && real && caseView && <CaseChoiceBoxes view={caseView} compact />}
    {!folded && <><div className="cmp-b">{real&&<PortalChoiceBox thread={t} />}{newUi ? real&&<DraftTools thread={t} priceWaits={jobAsk.length>0||gap.length>0} warnings={d.review&&!d.edited&&reviewShown ? (reviewLines.length?reviewLines:[GENERIC_WARNING]) : []} note={reviewedMaySend ? '' : REVIEW_NOTE} /> : <>{real&&<PersonDraftBox thread={t} />}{real&&<QuestionListBox thread={t} />}{real&&<VisitPersonChoiceBox thread={t} />}</>}{real&&aiAllowed&&!hasGap&&estimateLeftInDraft(t.q, d)&&featureVisible(workspace, 'PRISFORM_REDRAFT')&&<div className="row small muted mt4"><span>{PRISFORM_REDRAFT_TEXT.note}</span><Button variant="prototype" className="tchip" onClick={() => actions.regen(t.id)}><Icon name="spark" />{PRISFORM_REDRAFT_TEXT.button}</Button></div>}{real&&aiAllowed&&!hasGap&&!d.manual&&!d.busy&&!d.text.trim()&&<div className="row small muted mt4"><span>Skriv svaret själv eller</span><Button variant="prototype" className="tchip" onClick={() => workspace.realStore.retryAi(t.id)}><Icon name="spark" />Försök igen</Button></div>}{!newUi && <>{real&&d.review&&!d.edited&&reviewShown&&<div className="flag"><Icon name="warn" /><span className="cmp-warn">{(reviewLines.length?reviewLines:[GENERIC_WARNING]).map(line=><span key={line} className="cmp-warn-line">{line}</span>)}{!reviewedMaySend && <span className="cmp-warn-note muted">{REVIEW_NOTE}</span>}</span></div>}</>}{hasGap ? <div className="cmp-ta">{jobAsk.length ? <JobBankBox threadId={t.id} names={jobAsk} busy={Boolean(d.busy)} /> : gap.length ? <PriceGapBox threadId={t.id} names={gap} busy={Boolean(d.busy)} channel={t.ch} /> : <PriceChoiceBox threadId={t.id} names={choice} busy={Boolean(d.busy)} />}</div> : <div className="cmp-ta" aria-busy={real&&d.busy&&!d.sending}><textarea ref={textarea} id="dtext" aria-label="AI-förslag till svar" value={d.text} rows={3} readOnly={real&&d.busy} onChange={e => actions.editDraft(t.id, e.target.value)} />{real&&d.busy&&!d.sending&&<div className="cmp-ta-busy" role="status"><span className="spin" /><span><b>AI uppdaterar svarsutkastet…</b><span className="xs muted">Du kan redigera när det är klart.</span></span></div>}</div>}
      {/* The attached quote sits in the text box under the text, as in Hem's review; its card opens and removes it. */}
      {hasQuoteCard && t.q && <div className="cmp-quote-in-box"><AttachedQuoteCard label={d.att[quoteAttIndex]!} quote={t.q} inComposer disabled={Boolean(real && d.busy)} onOpen={() => actions.openDrawer(t.id)} onRemove={() => actions.delAtt(t.id, quoteAttIndex)} /></div>}
      {Array.isArray(draftDocIds) && draftDocIds.length > 0 && <div className="tools">{(draftDocIds as string[]).map(id => <span className="att" key={id}><Icon name="clip" />{workspace.data?.documentLibrary?.find(doc => doc.id === id)?.name ?? 'Dokument borttaget'}</span>)}</div>}
      <DraftAttachmentsPanel />
      {newUi ? null : <>
      <div className="tools">{aiAllowed && variants.map(([v, label]) => <Button variant="prototype" className={`tchip ${d.v === v ? 'selected' : ''}`} aria-pressed={d.v === v} key={v} disabled={real&&d.busy} onClick={() => actions.setDraft(t.id, v)}>{v === 'std' && <Icon name="spark" />}{label}</Button>)}<span className="grow" />{t.q && <Button variant="prototype" className="tchip" onClick={() => actions.openDrawer(t.id)}><Icon name="edit" />Ändra offerten</Button>}</div>
      <div className="tools"><AttachMenu own={ownItems} hasOwn={hasAttachments} disabled={false} label /> {d.att.map((a, i) => <span className="att" key={`${a}-${i}`}><Icon name={a.startsWith('Offert') ? 'offert' : 'clip'} />{a}<Button variant="prototype" title="Ta bort" aria-label={`Ta bort ${a}`} onClick={() => actions.delAtt(t.id, i)}><Icon name="x" /></Button></span>)}</div></>}</div>
    <div className={`cmp-f${priceLocks ? ' cmp-f-waits' : ''}`} {...(priceLocks ? { inert: true, 'aria-disabled': true } : {})}>{newUi && showWaWarning && <div className="cmp-window-warning" role="status"><Icon name="warn" /><span>24-timmarsfönstret har gått ut.</span><WaWindowNote compact /></div>}{newUi && !folded && <div className="tools cmp-v2-tools">
        {aiAllowed && !d.manual && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="prototype" className="tchip cmp-variant" disabled={real&&d.busy} aria-label={`AI-variant: ${variants.find(([v]) => v === d.v)?.[1] ?? 'AI-förslag'}`}><Icon name="spark" />{variants.find(([v]) => v === d.v)?.[1] ?? 'AI-förslag'}<span className="cmp-caret" aria-hidden="true">▾</span></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="ui-v2 v2-menu">
            {variants.map(([v, label]) => <DropdownMenuItem key={v} onSelect={() => actions.setDraft(t.id, v)} aria-checked={d.v === v} role="menuitemradio">{label}{d.v === v ? ' ✓' : ''}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>}
        <AttachMenu own={ownItems} hasOwn={hasAttachments} disabled={Boolean(real && d.busy)} menuClassName="ui-v2 v2-menu" />
      </div>}{embedded ? <div className="cmp-embedded-end">{channelPills}{footer}</div> : channelPills}
      {!embedded && <SendHelp whatsapp={Boolean(gate.note) && !d?.busy && !d?.sending} reason={!gate.ok ? gate.reason : undefined}><Button variant="prototype" className="btn btn-primary btn-sm confirm-send" disabled={!gate.ok} aria-describedby={gate.reason ? `send-why-${t.id}` : undefined} onClick={() => actions.send(t.id)}>{d.sending ? 'Skickar…' : 'Skicka'}</Button>{gate.reason && <span id={`send-why-${t.id}`} className="send-why" role="tooltip">{gate.reason}</span>}</SendHelp>}</div>
    {newUi && otherAtts.length > 0 && <div className="cmp-v2-atts-wrap">
      {otherAtts.length > 0 && <div className="tools cmp-v2-atts"><span className="xs muted b">Bifogat:</span>{otherAtts.map(({ label, index }) => { const isQuote = label.startsWith('Offert'); return <span className="att" key={`${label}-${index}`} title={label}>{isQuote && t.q ? <button type="button" className="cmp-att-open" onClick={() => actions.openDrawer(t.id)}><Icon name="offert" /><span className="truncate">{label}</span></button> : <><Icon name="clip" /><span className="truncate">{label}</span></>}<Button variant="prototype" title="Ta bort" aria-label={`Ta bort ${label}`} disabled={Boolean(real && d.busy)} onClick={() => actions.delAtt(t.id, index)}><Icon name="x" /></Button></span>; })}</div>}
    </div>}
    {(!real&&note&&!(newUi&&d.ch==='wa'&&!t.waWin)) && <div className="xs channel-note channel-note-warn"><Icon name="info" />{note}</div>}
    {needsSenderApproval && <div className="xs muted channel-note"><Icon name="info" />Godkänn avsändaren till höger innan du skickar.</div>}
    {real&&d.ch==='sms'&&<div className="xs muted channel-note"><Icon name="info" />SMS-utskick är inte kopplat. Välj WhatsApp eller e-post.</div>}
    {!newUi&&real&&d.ch==='wa'&&!t.waWin&&<div className="channel-note"><WaWindowNote /></div>}
    </>}
  </div></DraftAttachmentsProvider>;
}

/** One Bifoga button (paperclip): the composer's own items, then Dokument and Ladda upp when manual attachments are on. */
function AttachMenu({ own, hasOwn, disabled, label = false, menuClassName }: { own: ReactNode; hasOwn: boolean; disabled: boolean; label?: boolean; menuClassName?: string }) {
  const manual = useDraftAttachMenu();
  const any = hasOwn || Boolean(manual);
  return <DropdownMenu onOpenChange={open => manual?.onMenuOpenChange(open)}>
    <DropdownMenuTrigger asChild><Button variant="prototype" className="tchip attachment-select" aria-label="Bifoga" disabled={!any || disabled} title={!any ? 'Inget att bifoga' : undefined}><span className="attach-plus" aria-hidden="true"><Icon name="clip" /></span>{label && <span className="attach-label"> Bifoga</span>}</Button></DropdownMenuTrigger>
    <DropdownMenuContent align="start" className={menuClassName}>
      {manual?.libraryView ? manual.libraryItems : <>
        {own}
        {manual?.startItems}
        {!any && <DropdownMenuItem disabled>Inget att bifoga</DropdownMenuItem>}
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}