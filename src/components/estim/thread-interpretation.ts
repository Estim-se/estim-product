// IP-H: the saved interpretation of one conversation (threads.interpretation), read under the person's own access only
// by a box that needs it while its flag is on (the price box already reads it this way). The workspace never carries
// it (WORKSPACE_THREAD_COLUMNS). The last value per thread is kept for the visit, so a remount or a re-read after a
// rerun shows the previous value instead of flipping to "unknown".
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

const cache = new Map<string, unknown>();

/**
 * `undefined` while the first read runs (or failed), otherwise the stored interpretation (null when none). `refresh`
 * changes when something may have rewritten it (a rerun finished, new warnings): the value is then read again.
 * `enabled` false reads nothing and returns undefined.
 */
export function useThreadInterpretation(threadId: string, enabled: boolean, refresh: string): unknown {
  const [value, setValue] = useState<{ id: string; v: unknown } | null>(() => (cache.has(threadId) ? { id: threadId, v: cache.get(threadId) } : null));
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void supabase.from('threads').select('interpretation').eq('id', threadId).maybeSingle().then(res => {
      if (!live || res.error) return;
      const v = res.data ? (res.data as { interpretation?: unknown }).interpretation ?? null : null;
      cache.set(threadId, v);
      setValue({ id: threadId, v });
    }, () => { /* a failed read keeps the last value */ });
    return () => { live = false; };
  }, [threadId, enabled, refresh]);
  if (!enabled) return undefined;
  if (value?.id === threadId) return value.v;
  return cache.has(threadId) ? cache.get(threadId) : undefined;
}
