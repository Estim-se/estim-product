// estim Samtal in Inkorg: the call list hook, the Inbox item prefix and the mapping of unconfirmed calls to Inbox
// items. Kept apart from the components in samtal-inbox.tsx so that file only exports components (fast refresh).
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import type { Thread } from '@/data/inbox';
import { getSamtalA10Review, type CallTask } from '@/lib/samtal/a10/review.functions';
import { openTasksOf } from '@/lib/samtal/task-display';
import { useWorkspace } from './workspace-provider';

export const SAMTAL_ITEM = 'samtal:';
export type ReviewCall = { call: string; state: string; title: string; summary?: string; transcript?: { speaker: string | null; text: string }[];
  thread_id?: string | null; started_at?: string | null; tasks?: CallTask[]; heard?: { name: string | null; phone: string | null; caller: string | null; address: string | null } };

export function useSamtalCalls() {
  const workspace = useWorkspace(), load = useServerFn(getSamtalA10Review), company = workspace.data?.company;
  const q = useQuery({ queryKey: ['samtal-a10', company?.id], queryFn: () => load(), enabled: workspace.mode === 'real' && !!company, staleTime: 15000 });
  return (q.data?.enabled ? q.data.calls : []) as ReviewCall[];
}

export const samtalTime = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' }) : '';
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?';

// The open tasks shown beside an Inbox item: a call awaiting confirmation shows its own; a conversation shows those of
// every call handed off to it (a follow-up may move a task that belongs to an earlier call), each task once.
export function assignmentTasks(calls: ReviewCall[], id: string): CallTask[] {
  const own = calls.filter(c => SAMTAL_ITEM + c.call === id);
  return openTasksOf((own.length ? own : calls.filter(c => c.thread_id === id)).map(c => c.tasks));
}

// Unconfirmed calls as Inbox list items; the shape is the existing Thread so the existing list card renders them.
export function pendingCallThreads(calls: ReviewCall[]): Thread[] {
  return calls.filter(c => c.state === 'pending' || c.state === 'new').map(c => {
    const name = c.heard?.name || c.heard?.phone || c.heard?.caller || 'Okänd uppringare';
    return { id: SAMTAL_ITEM + c.call, customerId: SAMTAL_ITEM + c.call, name, ini: initials(name), ch: 'samtal', chs: ['samtal'], time: samtalTime(c.started_at), place: '', addr: c.heard?.address ?? '—',
      phone: c.heard?.phone ?? c.heard?.caller ?? '—', email: '—', job: c.title, status: 'svar', read: false, autopilot: false, waWin: false,
      msgs: [{ from: 'kund', ch: 'samtal', time: samtalTime(c.started_at), text: `Bekräfta kund: ${c.summary || c.title}` }], asks: [], facts: [], why: '', att: [], events: [], q: null } as unknown as Thread;
  });
}
