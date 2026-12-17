import { useState, type ReactNode } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import type { Message, Thread } from '@/data/inbox';
import { PROCEED_TEXT as T, nextStepsOpen, visitDraftText } from '@/lib/proceed-card';
import { questionControlOn } from '@/lib/question-list-box';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { visitSlotsValid } from '@/lib/visit-person-choice';
import { Button } from '@/components/ui/button';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { VisitSlotList } from './visit-person-choice-box';

/**
 * PROCEED_CARD (plan item 15): "Anna vill gå vidare med prisuppskattning #1004" as a card, with suggested next steps
 * inside the latest one: propose times for a site visit (into a reply draft, picked with the same time list as the
 * Platsbesök box), open the quote as a final quote, or ask follow-up questions. Every step ends in a draft or the
 * quote drawer; nothing is sent from here.
 */
export function ProceedCard({ message: m, thread: t, time }: { message: Message; thread: Thread; time: ReactNode }) {
  const workspace = useWorkspace();
  const { state, actions } = useEstim();
  const [visit, setVisit] = useState(false);
  const [slots, setSlots] = useState<string[]>(['']);
  const open = nextStepsOpen(t.msgs, m);
  const draft = state.drafts[t.id];
  const busy = Boolean(draft?.busy);
  const valid = visitSlotsValid(slots);
  // The AI writes only when the customer wrote last, and rewrites only an existing draft once there is a quote: the
  // step is offered only when pressing it does something.
  const canAsk = canUseAiDraft(t.msgs) && (!t.q || Boolean(draft));

  const toDraft = () => {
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
    if (draft && questionControlOn(workspace, t)) void workspace.realStore.questionReply(t.id, 'ask');
    else workspace.realStore.retryAi(t.id);
  };

  return <div className="proceed">
    <div className="proceed-card">
      <div className="proceed-head" role="status">
        <span className="proceed-icon" aria-hidden="true"><ArrowRight /></span>
        <span className="proceed-text"><b>{m.text}</b><span className="xs">{time}</span></span>
      </div>
      {open && <div className="proceed-next">
        <span className="small proceed-label">{T.next}</span>
        <div className="proceed-buttons">
          <button type="button" className={`draft-tool${visit ? ' is-open' : ''}`} aria-expanded={visit} onClick={() => setVisit(v => !v)}>{T.visit}</button>
          {t.q && <button type="button" className="draft-tool" onClick={finalQuote}>{T.final}</button>}
          {canAsk && <button type="button" className="draft-tool" disabled={busy} onClick={questions}>{T.questions}</button>}
        </div>
        {visit && <form className="proceed-visit" onSubmit={e => { e.preventDefault(); toDraft(); }}>
          <p className="small muted">{T.visitIntro}</p>
          <VisitSlotList slots={slots} busy={busy} onChange={setSlots} />
          <div className="visit-actions">
            <Button type="submit" className="visit-submit" disabled={busy || !valid}>{T.toDraft}</Button>
            {slots.length < 4 && <Button type="button" variant="outline" disabled={busy} onClick={() => setSlots(all => [...all, ''])}><Plus />{T.addTime}</Button>}
          </div>
        </form>}
      </div>}
    </div>
  </div>;
}
