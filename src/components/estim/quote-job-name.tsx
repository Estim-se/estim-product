import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Pencil } from 'lucide-react';
import type { Thread } from '@/data/inbox';
import { featurePartVisible } from '@/lib/feature-flag';
import { JOB_NAME_MAX, cleanJobName } from '@/lib/quote-job-name';
import { getQuoteJobName, setQuoteJobName } from '@/lib/quote-job-name.functions';
import { threadChannel } from '../../../supabase/functions/_shared/feature-flag';
import { useWorkspace } from './workspace-provider';

/**
 * QUOTE_JOB_NAME: the quote drawer's job name with a pen. The name is what the customer sees as "Uppdrag" when the
 * quote is sent; an emptied field goes back to the automatic name. Flag off or demo: today's plain thread job.
 */
export function QuoteJobName({ thread }: { thread: Pick<Thread, 'id' | 'ch' | 'job'> }) {
  const workspace = useWorkspace();
  const part = threadChannel(thread.ch);
  // Gate: with the flag off nothing below (its reads need a query client) mounts, and the name is today's.
  if (workspace.mode !== 'real' || !part || !featurePartVisible(workspace, 'QUOTE_JOB_NAME', part)) return <>{thread.job}</>;
  return <EditableJobName thread={thread} />;
}

function EditableJobName({ thread }: { thread: Pick<Thread, 'id' | 'ch' | 'job'> }) {
  const part = threadChannel(thread.ch);
  const on = true;
  const read = useServerFn(getQuoteJobName), write = useServerFn(setQuoteJobName);
  const client = useQueryClient();
  const key = ['quote-job-name', thread.id];
  const query = useQuery({ queryKey: key, queryFn: () => read({ data: { threadId: thread.id, channel: part ?? 'email' } }), enabled: on });
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const save = useMutation({ mutationFn: (name: string) => write({ data: { threadId: thread.id, channel: part ?? 'email', name } }),
    onSuccess: async out => {
      if (out.ok) { setTyped(null); setProblem(''); await client.invalidateQueries({ queryKey: key }); }
      else setProblem(out.reason === 'missing' ? 'Namnet kan inte sparas ännu. Funktionen behöver aktiveras från huvudprojektet.' : 'Namnet kunde inte sparas. Försök igen.');
    }, onError: () => setProblem('Namnet kunde inte sparas. Försök igen.') });
  if (!on || !query.data) return <>{thread.job}</>;
  const shown = query.data.name ?? query.data.auto;
  const submit = () => { if (typed === null || save.isPending) return; if (cleanJobName(typed) === (query.data?.name ?? '')) { setTyped(null); setProblem(''); return; } save.mutate(typed); };
  if (typed !== null) return <span className="quote-job-name is-editing">
    <input className="input quote-job-name-input" aria-label="Offertens namn" autoFocus maxLength={JOB_NAME_MAX} value={typed} placeholder={query.data.auto} disabled={save.isPending}
      onChange={e => setTyped(e.target.value)} onBlur={submit}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } else if (e.key === 'Escape') { e.stopPropagation(); setTyped(null); setProblem(''); } }} />
    {problem && <span className="quote-job-name-problem" role="alert">{problem}</span>}
  </span>;
  return <span className="quote-job-name">{shown}<button type="button" className="quote-job-name-edit" aria-label="Ändra offertens namn" title="Ändra offertens namn" onClick={() => { setProblem(''); setTyped(query.data?.name ?? query.data?.auto ?? ''); }}><Pencil aria-hidden="true" /></button></span>;
}
