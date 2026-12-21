// IP-H: the saved interpretation of one conversation (threads.interpretation), read under the person's own access only
// by a box that needs it while its flag is on (the price box already reads it this way). The workspace never carries
// it (WORKSPACE_THREAD_COLUMNS). The last value per thread is kept for the visit, so a remount or a re-read after a
// rerun shows the previous value instead of flipping to "unknown".
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

/** The read failed: the value is unknown, and a caller must stay usable rather than wait for it. */
export const INTERPRETATION_FAILED: unique symbol = Symbol('interpretation-failed');
export type ThreadInterpretation = unknown | typeof INTERPRETATION_FAILED;

const cache = new Map<string, unknown>();

/** Tests only: forget every kept value, so one test's read never shows in the next. */
export function clearThreadInterpretationCache() {
  cache.clear();
}

/**
 * `undefined` only while the first read for the thread runs; INTERPRETATION_FAILED when the read failed (and nothing
 * was kept from before); otherwise the stored interpretation (null when none). `refresh` changes when something may
 * have rewritten it (a rerun finished, new warnings): the value is then read again, keeping the last one meanwhile.
 * `enabled` false reads nothing and returns undefined.
 */
export function useThreadInterpretation(threadId: string, enabled: boolean, refresh: string): ThreadInterpretation {
  const [value, setValue] = useState<{ id: string; v: ThreadInterpretation } | null>(() => (cache.has(threadId) ? { id: threadId, v: cache.get(threadId) } : null));
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const failed = () => {
      if (live && !cache.has(threadId)) setValue({ id: threadId, v: INTERPRETATION_FAILED });
    };
    void supabase.from('threads').select('interpretation').eq('id', threadId).maybeSingle().then(res => {
      if (!live) return;
      if (res.error) { failed(); return; }
      const v = res.data ? (res.data as { interpretation?: unknown }).interpretation ?? null : null;
      cache.set(threadId, v);
      setValue({ id: threadId, v });
    }, failed);
    return () => { live = false; };
  }, [threadId, enabled, refresh]);
  if (!enabled) return undefined;
  if (value?.id === threadId) return value.v;
  return cache.has(threadId) ? cache.get(threadId) : undefined;
}
