// estim Samtal in Inkorg: calls awaiting confirmation are listed as ordinary Inbox items (phone icon, "Samtal"),
// and the selected call shows its summary, transcript, tasks and the existing A9/A10 confirmation in the
// conversation column. An uncertain call is never attached to a customer here; it stays its own item until confirmed.
import type { CallTask } from '@/lib/samtal/a10/review.functions';
import { TASK_KIND, TASK_STATE } from '@/lib/samtal/labels';
import { taskBooking, taskDue } from '@/lib/samtal/task-display';
import { SamtalA10ReviewPanel } from './samtal-a10-review';
import { SAMTAL_ITEM, assignmentTasks, useSamtalCalls, type ReviewCall } from './samtal-inbox-data';

// Open tasks, reminders and appointments, each once, soonest first; a booked or preliminary state for appointments.
function Tasks({ tasks }: { tasks: CallTask[] }) {
  if (!tasks.length) return null;
  return <div className="card"><h3>Uppgifter och påminnelser</h3><div className="kv">{tasks.map(t => {
    const due = taskDue(t), booking = taskBooking(t);
    return <div key={t.id}><span>{TASK_KIND[t.kind] ?? t.kind}</span><span>{t.title}{due ? ` · ${due}` : ''}{booking ? ` · ${booking}` : ''} <span className="xs muted">({TASK_STATE[t.state] ?? t.state})</span></span></div>;
  })}</div></div>;
}
function Transcript({ c }: { c: ReviewCall }) {
  if (!c.transcript?.length) return null;
  return <details className="small"><summary>Visa samtalet</summary><div className="mt8 space-y-1">{c.transcript.map((l, i) =>
    <p key={i}>{l.speaker && <b>{l.speaker}: </b>}{l.text}</p>)}</div></details>;
}

// The selected unconfirmed call, shown in the conversation column; nothing is attached to a customer until confirmed.
export function SamtalCallPane({ id, onDone }: { id: string; onDone: (threadId: string | null) => void }) {
  const call = useSamtalCalls().find(c => SAMTAL_ITEM + c.call === id);
  if (!call) return <div className="card m16 small muted">Samtalet är redan hanterat.</div>;
  return <div className="card m16 space-y-3 min-w-0" aria-label="Samtal att bekräfta">
    <div className="small"><b>Sammanfattning:</b> {call.summary || call.title}</div><Transcript c={call} />
    <SamtalA10ReviewPanel only={call.call} onDone={onDone} /></div>;
}
// For a call awaiting confirmation: its own tasks. For a conversation: the tasks of every call on that assignment.
export function SamtalCallTasks({ id }: { id: string }) {
  return <Tasks tasks={assignmentTasks(useSamtalCalls(), id)} />;
}

// A confirmed call inside its ordinary conversation: the original transcript (the summary is the call's message).
export function SamtalCallDetails({ threadId }: { threadId: string }) {
  const calls = useSamtalCalls().filter(c => c.thread_id === threadId && c.transcript?.length);
  if (!calls.length) return null;
  return <div className="p16 min-w-0">{calls.map(c => <Transcript key={c.call} c={c} />)}</div>;
}
