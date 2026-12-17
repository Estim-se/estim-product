import { supabase } from '@/integrations/supabase/client';
import { casesOnFor } from '@/lib/case-conversations';
import { declinesWholeJob, priceBeforeJobOn } from '@/lib/price-before-job';
import { useWorkspace } from './workspace-provider';

/**
 * PRICE_BEFORE_NEW_JOB: when the craftsman declines a whole new job in the price box or in "Gör ni detta?", its open
 * "Nytt jobb" choice is closed as a case of its own (no quote), so they are not asked where a job they do not take
 * belongs. Called before the request is run again, so that one run sees the closed choice. Under the person's own
 * access; a failure changes nothing and the choice simply stays.
 */
export function useCloseDeclinedChoice() {
  const workspace = useWorkspace();
  return async (threadId: string, declined: readonly string[], all: boolean): Promise<void> => {
    const thread = workspace.realStore?.getSnapshot?.().threads.find(t => t.id === threadId);
    const state = thread?.case?.conversation?.choice?.state;
    if (!thread || (state !== 'vantar' && state !== 'fraga')) return;
    if (!casesOnFor(workspace, thread.ch) || !priceBeforeJobOn(workspace, thread.ch)) return;
    try {
      let whole = all;
      if (!whole && declined.length) {
        const res = await supabase.from('threads').select('interpretation').eq('id', threadId).maybeSingle();
        whole = !res.error && declinesWholeJob(res.data?.interpretation, declined, false);
      }
      if (whole) await supabase.rpc('estim_case_choose', { tid: threadId, choice: 'eget' } as never);
    } catch { /* the choice stays open */ }
  };
}
