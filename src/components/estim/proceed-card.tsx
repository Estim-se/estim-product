import { useId, useState, type ReactNode } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import type { Message, Thread } from '@/data/inbox';
import { PROCEED_TEXT as T, nextStepsOpen, parseProceed, visitDraftText } from '@/lib/proceed-card';
import { questionControlOn } from '@/lib/question-list-box';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { visitSlotsValid } from '@/lib/visit-person-choice';
import { Button } from '@/components/ui/button';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { VisitSlotList } from './visit-person-choice-box';
import { useCaseConversation } from './case-conversation';
import { caseName } from '@/lib/case-conversations';

/**
 * PROCEED_CARD (plan item 15): "Anna vill gå vidare med prisuppskattning #1004" as a card, with suggested next steps
 * inside the latest one: propose times for a site visit (into a reply draft, picked with the same time list as the
 * Platsbesök box), open the quote as a final quote, or ask follow-up questions. Every step ends in a draft or the
 * quote drawer; nothing is sent from here.
 */
export function ProceedCard({ message: m, thread: t, time, steps = true }: { message: Message; thread: Thread; time: ReactNode; /** IP-H: false where no reply box is mounted (the read-only Offerter panel): no next steps, so nothing writes a draft no one sees. */ steps?: boolean }) {
  const workspace = useWorkspace();
  const { state, actions } = useEstim();
  const [visit, setVisit] = useState(false);
  const [slots, setSlots] = useState<string[]>(['']);
  const open = steps && nextStepsOpen(t.msgs, m);
  const draft = state.drafts[t.id];
  const busy = Boolean(draft?.busy);
  const valid = visitSlotsValid(slots);
  // The AI writes only when the customer wrote last, and rewrites only an existing draft once there is a quote.
  // A person's own text is never rewritten from here (without PERSON_DRAFT_KEEP "Försök igen" would replace it): the
  // reply box is focused instead.
  const personText = Boolean(draft && (draft.edited || draft.manual) && draft.text.trim());
  const aiAsk = canUseAiDraft(t.msgs) && (!t.q || Boolean(draft)) && !personText;
  // IP-H (IR 16): the proceed event counts as the customer writing last, so Följdfrågor is offered on the open card
  // even when the customer wrote nothing after it; without an AI path it opens an empty reply for the person.
  // TODO(IP-F9): write-reply's proceed_step lets this button start an AI draft that reads the portal message.
  const canAsk = open;
  // CASES: the reply box belongs to one case of the conversation (the drafting case). A step that writes a draft for
  // another case would write where the person cannot see it, so it waits and says whose reply box it is.
  const conv = useCaseConversation(t);
  const elsewhere = conv && conv.drafting.id !== t.id ? T.replyElsewhere(caseName(conv.drafting)) : null;
  const whyId = useId();
  const why = elsewhere ? { 'aria-describedby': whyId } : {};
  const parsed = parseProceed(m.text);

  const toDraft = () => {
    if (elsewhere) return;
    // Recheck the clock on click, not just at the last render.
    const text = visitSlotsValid(slots) ? visitDraftText((t.name ?? '').split(' ')[0] ?? '', slots, workspace.data?.company?.name ?? '') : null;
    if (!text) return;
    if (!draft) actions.startDraft(t.id, t.ch, text);
    else if (!draft.text.trim() || window.confirm(T.replace)) actions.editDraft(t.id, text);
    else return;
    setVisit(false);
  };
  const finalQuote = () => { actions.openDrawer(t.id); actions.setPriceForm('fast'); };
  const questions = () => {
    if (elsewhere) return;
    if (aiAsk) {
      if (draft && questionControlOn(workspace, t)) void workspace.realStore.questionReply(t.id, 'ask');
      else workspace.realStore.retryAi(t.id);
      return;
    }
    if (!draft) actions.startDraft(t.id, t.ch, '');
    // The reply box is drawn after this render; focus it once it is there.
    requestAnimationFrame(() => document.getElementById('dtext')?.focus());
  };

  return <div className="proceed">
    <div className="proceed-card">
      <div className="proceed-head" role="status">
        <span className="proceed-icon" aria-hidden="true"><ArrowRight /></span>
        <span className="proceed-text">{parsed ? <b>{T.heading(parsed.name, parsed.nr)}</b> : <b>{m.text}</b>}<span className="xs">{time}</span></span>
      </div>
      {/* IP-H (IR 16): only a person reads the customer's message, so it stands out under the heading. */}
      {parsed?.message && <p className="proceed-message"><span className="small b">{T.message}</span> <span>{parsed.message}</span></p>}
      {open && <div className="proceed-next">
        <span className="small proceed-label">{T.next}</span>
        {elsewhere && <span id={whyId} className="xs proceed-why">{elsewhere}</span>}
        <div className="proceed-buttons">
          <button type="button" className={`draft-tool${visit ? ' is-open' : ''}`} aria-expanded={visit} onClick={() => setVisit(v => !v)}>{T.visit}</button>
          {t.q && <button type="button" className="draft-tool" onClick={finalQuote}>{T.final}</button>}
          {canAsk && <button type="button" className="draft-tool" disabled={busy || Boolean(elsewhere)} {...why} onClick={questions}>{T.questions}</button>}
        </div>
        {visit && <form className="proceed-visit" onSubmit={e => { e.preventDefault(); toDraft(); }}>
          <p className="small muted">{T.visitIntro}</p>
          <VisitSlotList slots={slots} busy={busy} onChange={setSlots} />
          <div className="visit-actions">
            <Button type="submit" className="visit-submit" disabled={busy || !valid || Boolean(elsewhere)} {...why}>{T.toDraft}</Button>
            {slots.length < 4 && <Button type="button" variant="outline" disabled={busy} onClick={() => setSlots(all => [...all, ''])}><Plus />{T.addTime}</Button>}
          </div>
        </form>}
      </div>}
    </div>
  </div>;
}
