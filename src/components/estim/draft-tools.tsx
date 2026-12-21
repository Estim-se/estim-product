import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CircleHelp, FilePlus, MapPin, FileText, TriangleAlert, X } from 'lucide-react';
import type { Thread } from '@/data/inbox';
import { holdFor, personDraftBox, personDraftKeepOn } from '@/lib/person-draft';
import { answeredCount, questionListFor, questionRoundOpen, questionRows, questionControlOn, quoteSent } from '@/lib/question-list-box';
import { visitChoiceOn, visitProposalInDraft } from '@/lib/visit-person-choice';
import { sentVisitTimes } from '@/lib/ongoing';
import { CASE_TEXT, caseTitle, withoutCaseChoiceWait } from '@/lib/case-conversations';
import { CaseChoiceBoxes, openCaseChoices, useCaseConversation } from './case-conversation';
import { PersonDraftBox } from './person-draft-box';
import { QuestionListBox } from './question-list-box';
import { VisitPersonChoiceBox } from './visit-person-choice-box';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { priceBeforeJobOn } from '@/lib/price-before-job';
import { featurePartVisible } from '@/lib/feature-flag';

/** Visit-local acknowledgements only; changed text or warnings invalidate every check. No draft writes or send gates. */
export function useWarningChecks(key: string, warnings: readonly string[]) {
  const [value, setValue] = useState<{ key: string; checked: number[] }>({ key, checked: [] });
  // Forget rather than merely hide old checks: returning to an earlier text must not restore them.
  if (value.key !== key) setValue({ key, checked: [] });
  const checked = value.key === key ? value.checked : [];
  return { checked, remaining: warnings.length - checked.length, toggle: (index: number) => {
    if (index < 0 || index >= warnings.length) return;
    setValue(current => { const previous = current.key === key ? current.checked : [];
      return { key, checked: previous.includes(index) ? previous.filter(i => i !== index) : [...previous, index] };
    });
  } };
}

export function WarningChecklist({ warnings, checked, toggle }: { warnings: readonly string[]; checked: readonly number[]; toggle: (index: number) => void }) {
  return <ul className="draft-warning-checks">{warnings.map((warning, index) => <li key={`${index}-${warning}`} className={checked.includes(index) ? 'is-checked' : ''}>
    <label><input type="checkbox" checked={checked.includes(index)} onChange={() => toggle(index)} /><span>{warning}</span></label>
  </li>)}</ul>;
}

export type DraftTool = { id: string; label: string; heading?: string; icon: ReactNode; count?: number; progress?: { answered: number; total: number }; attentionKey?: string; done?: boolean; content: ReactNode };
/** Local disclosure only: closing never acknowledges a warning or changes a send gate. */
export function DraftToolRow({ entries, warningKey = '', openFirst }: { entries: readonly DraftTool[]; warningKey?: string; openFirst?: string | undefined }) {
  // A choice that holds the draft back opens first; otherwise new warnings do.
  const start = openFirst ?? (warningKey ? 'warnings' : null);
  const [selection, setSelection] = useState<{ id: string | null; warningKey: string }>({ id: start, warningKey });
  // New warnings replace the selection, even when the previous warning panel was dismissed.
  const selected = selection.warningKey !== warningKey ? start : selection.id;
  useEffect(() => { if (selection.warningKey !== warningKey) setSelection({ id: start, warningKey }); }, [warningKey, selection.warningKey, start]);
  const panelId = useId();
  const active = entries.find(e => e.id === selected);
  const previouslyDone = useRef(false);
  const warningsDone = entries.some(e => e.id === 'warnings' && e.done);
  useEffect(() => {
    if (warningsDone && !previouslyDone.current) setSelection(current => current.id === 'warnings' ? { id: null, warningKey } : current);
    previouslyDone.current = warningsDone;
  }, [warningsDone, warningKey]);
  if (!entries.length) return null;
  return <div className="draft-tools">
    <div className="draft-tools-row" role="group" aria-label="Stöd för svarsutkastet">{entries.map(entry => <button key={entry.id} type="button" className={`draft-tool${entry.id === active?.id ? ' is-open' : ''}${entry.attentionKey ? ' needs-look' : ''}`} aria-expanded={entry.id === active?.id} aria-controls={entry.id === active?.id ? `${panelId}-${entry.id}` : undefined} onClick={() => setSelection({ id: entry.id === active?.id ? null : entry.id, warningKey })}>
      {entry.icon}<span>{entry.label}</span>{entry.progress ? <span className="draft-tool-progress" aria-label={`${entry.progress.answered} av ${entry.progress.total} besvarade`}>{entry.progress.answered}/{entry.progress.total}</span> : typeof entry.count === 'number' && entry.count > 0 ? <span className="draft-tool-count">{entry.count}</span> : null}
      {entry.attentionKey && <span className="draft-tool-unopened" role="img" aria-label="Val behövs">!</span>}
      {entry.done && <span className="draft-tool-complete" role="img" aria-label="Klart">✓</span>}
    </button>)}</div>
    {entries.map(entry => <div key={entry.id} id={`${panelId}-${entry.id}`} hidden={active?.id !== entry.id} className="draft-tool-panel" role="region" aria-label={entry.label}>
      <div className="draft-tool-panel-head">{entry.heading && <b>{entry.heading}</b>}<button type="button" className="draft-tool-close" aria-label={`Stäng ${entry.label.toLowerCase()}`} onClick={() => setSelection({ id: null, warningKey })}><X /></button></div>
      {entry.content}
    </div>)}
  </div>;
}

export function DraftTools({ thread, warnings: given = [], note = '', onSelectCase, priceWaits = false }: { thread: Thread; warnings?: readonly string[]; note?: string; onSelectCase?: ((id: string) => void) | undefined; /** The price box or "Gör ni detta?" waits below: it is answered first. */ priceWaits?: boolean }) {
  const workspace = useWorkspace();
  const { state } = useEstim();
  const draft = state.drafts[thread.id];
  const list = questionListFor(workspace, thread);
  const questions = list && !(questionControlOn(workspace, thread) && quoteSent(thread.msgs)) ? questionRows(list) : null;
  const person = personDraftKeepOn(workspace, thread.ch) && personDraftBox(true, holdFor(workspace.data?.draftHolds, thread.id), draft, thread.msgs);
  const visit = visitChoiceOn(workspace, thread.ch) && workspace.data?.visitRecommendations?.[thread.id];
  const proposed = visitProposalInDraft(draft?.text);
  // Already sent to the customer and not in this draft: the proposal shows in the sent message, so the button leaves.
  const visitSent = Boolean(visit && !proposed && sentVisitTimes(thread.msgs));
  // The visit belongs to the round after the questions: while questions to the customer are open and no quote went out, it waits.
  // IP-H: with QUESTION_CONTROL the round is over once nothing is left to ask or await, as on the server.
  const asking = Boolean(list && !proposed && !quoteSent(thread.msgs) && questionRoundOpen(list, questionControlOn(workspace, thread)));
  // CASES: the craftsman's choice for a new job sits in the row instead of in a box of its own.
  const conv = useCaseConversation(thread);
  // PRICE_BEFORE_NEW_JOB, one thing at a time: while a price (or "Gör ni detta?") is asked for, the new-job choice waits. A job the
  // craftsman declines there never needs the choice; one they price gets it afterwards.
  const priceFirst = priceWaits && priceBeforeJobOn(workspace, thread.ch);
  const choices = conv && !priceFirst ? openCaseChoices(conv) : [];
  const waiting = choices.filter(c => c.case?.conversation?.choice?.state === 'vantar');
  const warnings = choices.length || priceFirst ? withoutCaseChoiceWait(given) : given;
  const checkOn = featurePartVisible(workspace, 'LOOK_FIXES', 'review_checks');
  const checkKey = JSON.stringify([thread.id, draft?.text, warnings]);
  const checks = useWarningChecks(checkKey, warnings);
  // The price box is the only thing to answer: every button of the row waits until it is.
  if (priceFirst) return null;
  const entries: DraftTool[] = [];
  if (conv && choices.length) entries.push({ id: 'case', label: 'Nytt jobb', heading: choices.length === 1 && choices[0] ? CASE_TEXT.choiceTitle(caseTitle(choices[0])) : 'Kunden nämner nya jobb', icon: <FilePlus />, ...(waiting.length ? { attentionKey: waiting.map(c => c.id).join(',') } : {}), content: <CaseChoiceBoxes view={conv} inTool onSelectCase={onSelectCase} /> });
  // IP-H (IR 2): with QUESTION_CONTROL the counter counts "Kunden vet inte" as answered, as the server does.
  if (questions && list) { const answered = answeredCount(list, questionControlOn(workspace, thread)); entries.push({ id: 'questions', label: 'Frågor', heading: 'Frågor till kunden', icon: <CircleHelp />, progress: { answered, total: questions.length }, content: <QuestionListBox thread={thread} defaultOpen /> }); }
  if (visit && !visitSent && !asking) entries.push({ id: 'visit', label: 'Platsbesök', heading: proposed ? 'Platsbesök' : 'Platsbesök rekommenderas för:', icon: <MapPin />, ...(proposed ? { done: true } : { attentionKey: visit.scope }), content: <VisitPersonChoiceBox thread={thread} panelHeading /> });
  if (warnings.length) entries.push({ id: 'warnings', label: 'Kontrollera', heading: 'Kontrollera utkast', icon: <TriangleAlert />, count: checkOn ? checks.remaining : warnings.length, done: checkOn && checks.remaining === 0, content: <div className="draft-tool-warnings">{checkOn ? <WarningChecklist warnings={warnings} checked={checks.checked} toggle={checks.toggle} /> : <ul>{warnings.map(w => <li key={w}>{w}</li>)}</ul>}{note && <p className="muted">{note}</p>}</div> });
  if (person) entries.push({ id: 'person', label: 'Sparad text', icon: <FileText />, content: <PersonDraftBox thread={thread} /> });
  return workspace.mode === 'real' ? <DraftToolRow key={thread.id} entries={entries} warningKey={warnings.length ? (checkOn ? checkKey : JSON.stringify(warnings)) : ''} openFirst={waiting.length ? 'case' : undefined} /> : null;
}
