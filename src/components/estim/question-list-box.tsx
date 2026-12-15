import { useEffect, useId, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Thread } from '@/data/inbox';
import { plainClickCloses, questionListFor, questionListShortSummary, questionListSummary, questionNotices, questionRows } from '@/lib/question-list-box';
import { Icon } from './icon';
import { useWorkspace } from './workspace-provider';

/**
 * Frågor till kunden (flag QUESTION_LIST, per thread channel): a collapsible box above the draft with the questions
 * the AI keeps track of, each with its status, the customer's quoted answer and what the craftsman needs to know.
 * Read-only: it never changes the draft, starts no AI job and sends nothing. Renders nothing with the flag off, outside
 * the ticked channels or when the conversation has no listed questions.
 * Open, the whole box closes on a plain click. A drag (selecting text) or selected text keeps it open.
 */
export function QuestionListBox({ thread, compact = false, short = false }: { thread: Thread; compact?: boolean; short?: boolean }) {
  const workspace = useWorkspace();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  // Where the pointer went down in the open box: a press that moved before its click was a drag, not a plain click.
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { setOpen(false); }, [thread.id]);
  const list = workspace.mode === 'real' ? questionListFor(workspace, thread) : null;
  if (!list) return null;
  const notices = questionNotices(list);
  const closeOnPlainClick = (e: ReactMouseEvent<HTMLElement>) => {
    const closes = plainClickCloses(pressedAt.current, { x: e.clientX, y: e.clientY }, window.getSelection?.()?.toString());
    pressedAt.current = null;
    if (closes) setOpen(false);
  };

  return <section className={`question-list${compact ? ' question-list-compact' : ''}${short ? ' question-list-short' : ''}`} aria-label="Frågor till kunden"
    onPointerDown={open ? (e) => { pressedAt.current = { x: e.clientX, y: e.clientY }; } : undefined}
    onClick={open ? closeOnPlainClick : undefined}>
    <button type="button" className="question-list-head" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={(e) => { e.stopPropagation(); setOpen(o => !o); }}>
      <Icon name={notices.length ? 'warn' : 'chatt'} />
      <span className="question-list-summary">{short ? questionListShortSummary(list) : questionListSummary(list)}</span>
      <span className={`question-list-chev${open ? ' up' : ''}`} aria-hidden="true"><Icon name="chev" /></span>
    </button>
    {open && <div id={panelId} className="question-list-body">
      {notices.length > 0 && <ul className="question-list-notices" aria-label="Att veta inför offerten">
        {notices.map(n => <li key={n} className="small"><Icon name="warn" /><span>{n}</span></li>)}
      </ul>}
      <ol className="question-list-items">
        {questionRows(list).map(q => <li key={q.id} className={`question-list-item is-${q.status}`}>
          <div className="question-list-line"><span className="small">{q.text}</span><span className="question-list-status xs">{q.statusText}</span></div>
          {q.answer && <blockquote className="xs muted question-list-answer">Kunden: "{q.answer}"</blockquote>}
          {q.likely && <p className="xs muted question-list-answer">Troligt svar, bekräftas i nästa svar: "{q.likely}"</p>}
        </li>)}
      </ol>
      <p className="xs muted question-list-note">AI:n håller reda på frågorna. Rutan ändrar inte svarsutkastet och inget skickas.</p>
    </div>}
  </section>;
}
