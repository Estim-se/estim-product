import { useEffect, useId, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Thread } from '@/data/inbox';
import { useServerFn } from '@tanstack/react-start';
import { Check, Pencil, X } from 'lucide-react';
import { QUESTION_CONTROL_TEXT as T, allQuestionsClosed, askButton, plainClickCloses, priceButton, questionControlOn, questionEditError, questionListFor, questionListShortSummary, questionListSummary, questionNotices, questionOpenFor, questionRows, quoteSent, type QuestionButton } from '@/lib/question-list-box';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { priceBeforeJobOn } from '@/lib/price-before-job';
import { missingPriceItems } from '../../../supabase/functions/_shared/price-gap';
import { editQuestion } from '@/lib/question-control.functions';
import { threadChannel } from '../../../supabase/functions/_shared/feature-flag';
import { Icon } from './icon';
import { useWorkspace } from './workspace-provider';
import { useEstim } from './store-provider';
import { useCaseConversation } from './case-conversation';
import { INTERPRETATION_FAILED, useThreadInterpretation } from './thread-interpretation';

/**
 * Frågor till kunden (flag QUESTION_LIST, per thread channel): a collapsible box above the draft with the questions
 * the AI keeps track of, each with its status, the customer's quoted answer and what the craftsman needs to know.
 * Read-only: it never changes the draft, starts no AI job and sends nothing. Renders nothing with the flag off, outside
 * the ticked channels or when the conversation has no listed questions.
 * Open, the whole box closes on a plain click. A drag (selecting text) or selected text keeps it open.
 */
export function QuestionListBox({ thread, compact = false, short = false, defaultOpen = false }: { thread: Thread; compact?: boolean; short?: boolean; defaultOpen?: boolean }) {
  const workspace = useWorkspace();
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  // Where the pointer went down in the open box: a press that moved before its click was a drag, not a plain click.
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { setOpen(defaultOpen); }, [thread.id, defaultOpen]);
  const list = workspace.mode === 'real' ? questionListFor(workspace, thread) : null;
  // QUESTION_CONTROL (plan item 9, per thread channel): the craftsman closes questions and chooses the next reply.
  // Off: the box is read-only exactly as before.
  const control = workspace.mode === 'real' && questionControlOn(workspace, thread);
  const edit = useServerFn(editQuestion);
  const [working, setWorking] = useState(false);
  const [writing, setWriting] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [problem, setProblem] = useState('');
  // IP-H (IR 2, IR 3): the next-reply buttons, decided by pure rules in src/lib/question-list-box.ts. The interpretation
  // is read only with QUESTION_CONTROL and the price box on for the channel, to tell "Ange pris nu" from "Ge pris utan svaren".
  const { state } = useEstim();
  const draft = state.drafts[thread.id];
  const conv = useCaseConversation(thread);
  const gapPart = threadChannel(thread.ch);
  const gapOn = Boolean(gapPart && workspace.data?.priceGapChannels?.includes(gapPart));
  const interpretation = useThreadInterpretation(thread.id, Boolean(list && control && gapOn), `${thread.status}|${draft?.busy ? 1 : 0}|${(draft?.warn ?? []).join('\n')}`);
  if (!list) return null;
  if (control && quoteSent(thread.msgs)) return null;
  // IP-H: one rule for "open" under QUESTION_CONTROL ("Kunden vet inte" is the customer's answer, as on the server).
  const closed = control && allQuestionsClosed(list, true);
  const part = threadChannel(thread.ch);
  const act = async (questionId: string, action: 'done' | 'remove' | 'answer', text?: string) => {
    if (!part || working) return;
    setWorking(true); setProblem('');
    try {
      const out = await edit({ data: { threadId: thread.id, channel: part, questionId, action, ...(text ? { answer: text } : {}) } });
      if (!out.ok) setProblem(questionEditError(out.reason));
      else { setWriting(null); setAnswer(''); await workspace.refresh?.(); }
    } catch { setProblem(T.failed); } finally { setWorking(false); }
  };
  const reply = (mode: 'ask' | 'price') => { if (!defaultOpen) setOpen(false); void workspace.realStore.questionReply?.(thread.id, mode); };
  const notices = questionNotices(list);
  const ctx = { busy: Boolean(draft?.busy) || thread.status === 'analys' || working, aiAllowed: canUseAiDraft(thread.msgs) };
  const ask = askButton(list, thread.msgs, draft?.text, ctx);
  // CASES: the drafting case's own new-job choice (this box belongs to the drafting case). A failed read of the
  // interpretation is "unknown but usable": both labels make the same call.
  const ownChoice = conv ? thread.case?.conversation?.choice?.state : null;
  const price = priceButton({ ...ctx, caseChoice: ownChoice === 'vantar' || ownChoice === 'fraga' ? ownChoice : null, priceFirst: priceBeforeJobOn(workspace, thread.ch),
    priceMissing: !gapOn || interpretation === INTERPRETATION_FAILED ? false : interpretation === undefined ? null : missingPriceItems(interpretation).length > 0 });
  const closeOnPlainClick = (e: ReactMouseEvent<HTMLElement>) => {
    const closes = plainClickCloses(pressedAt.current, { x: e.clientX, y: e.clientY }, window.getSelection?.()?.toString());
    pressedAt.current = null;
    if (closes) setOpen(false);
  };

  return <section className={`question-list${compact ? ' question-list-compact' : ''}${short ? ' question-list-short' : ''}`} aria-label="Frågor till kunden"
    onPointerDown={open && !defaultOpen ? (e) => { pressedAt.current = { x: e.clientX, y: e.clientY }; } : undefined}
    onClick={open && !defaultOpen ? closeOnPlainClick : undefined}>
    <button type="button" className="question-list-head" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={(e) => { e.stopPropagation(); setOpen(o => !o); }}>
      <Icon name={notices.length ? 'warn' : 'chatt'} />
      <span className="question-list-summary">{closed ? T.allDone : short ? questionListShortSummary(list) : questionListSummary(list)}</span>
      <span className={`question-list-chev${open ? ' up' : ''}`} aria-hidden="true"><Icon name="chev" /></span>
    </button>
    {open && <div id={panelId} className="question-list-body">
      {notices.length > 0 && <ul className="question-list-notices" aria-label="Att veta inför offerten">
        {notices.map(n => <li key={n} className="small"><Icon name="warn" /><span>{n}</span></li>)}
      </ul>}
      <ol className="question-list-items">
        {questionRows(list).map(q => <li key={q.id} className={`question-list-item is-${q.status}`}>
          <div className="question-list-line"><span className="small">{q.text}</span><span className="question-list-status xs">{q.statusText}</span></div>
          {q.answer && <blockquote className="xs muted question-list-answer">{q.byPerson ? 'Ert svar' : 'Kunden'}: "{q.answer}"</blockquote>}
          {control && questionOpenFor(q.status, true) && <div className="question-list-actions" onClick={e => e.stopPropagation()}>
            {writing === q.id
              ? <form className="question-list-write" onSubmit={e => { e.preventDefault(); if (answer.trim()) void act(q.id, 'answer', answer.trim()); }}>
                  <input className="input sm" aria-label={`Svar på: ${q.text}`} value={answer} maxLength={300} autoFocus disabled={working} onChange={e => setAnswer(e.target.value)} />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={working || !answer.trim()}>{T.save}</button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={working} onClick={() => { setWriting(null); setAnswer(''); }}>{T.cancel}</button>
                </form>
              : <>
                  <button type="button" className="question-list-act" aria-label={`${T.done}: ${q.text}`} title={T.done} disabled={working} onClick={() => void act(q.id, 'done')}><Check aria-hidden="true" /></button>
                  <button type="button" className="question-list-act" aria-label={`${T.remove}: ${q.text}`} title={T.remove} disabled={working} onClick={() => void act(q.id, 'remove')}><X aria-hidden="true" /></button>
                  <button type="button" className="question-list-act" aria-label={`${T.answer}: ${q.text}`} title={T.answer} disabled={working} onClick={() => { setWriting(q.id); setAnswer(''); }}><Pencil aria-hidden="true" /></button>
                </>}
          </div>}
          {q.likely && <p className="xs muted question-list-answer">Troligt svar, bekräftas i nästa svar: "{q.likely}"</p>}
        </li>)}
      </ol>
      {problem && <p className="small question-list-problem" role="alert">{problem}</p>}
      {control && !closed && <div className="question-list-next" onClick={e => e.stopPropagation()}>
        <NextReplyButton id={`${panelId}-ask`} button={ask} onClick={() => reply('ask')} />
        <NextReplyButton id={`${panelId}-price`} button={price} onClick={() => reply('price')} />
      </div>}
    </div>}
  </section>;
}

/** A next-reply button; when it cannot be used, its reason stands beside it instead of a click that does nothing. */
function NextReplyButton({ id, button, onClick }: { id: string; button: QuestionButton; onClick: () => void }) {
  return <span className="question-list-next-btn">
    <button type="button" className="btn btn-ghost btn-sm" disabled={!button.enabled} aria-describedby={button.reason ? id : undefined} onClick={onClick}>{button.label}</button>
    {button.reason && <span id={id} className="xs muted question-list-why">{button.reason}</span>}
  </span>;
}
