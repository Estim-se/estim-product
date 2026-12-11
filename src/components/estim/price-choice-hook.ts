// Reads for the price choice (flag QUOTE_KEEP_EDITS), kept apart from the components that show it.
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { priceChoiceCovered, replaceableLines, type PriceChoiceSums } from '@/lib/price-choice';
import { useWorkspace } from './workspace-provider';

/**
 * The saved interpretation of a conversation, read under the person's own access (the workspace read leaves it out).
 * `stamp` re-reads it when what it describes has changed (a new quote version, a rerun). Null until read or on failure.
 */
export function useInterpretation(threadId: string | undefined, enabled: boolean, stamp: string): { value: unknown; failed: boolean } {
  const [read, setRead] = useState<{ key: string; value: unknown; failed: boolean } | null>(null);
  const key = `${threadId ?? ''}\u0000${stamp}`;
  useEffect(() => {
    if (!threadId || !enabled) return;
    let live = true;
    void supabase.from('threads').select('interpretation').eq('id', threadId).maybeSingle().then(res => {
      if (live) setRead({ key, value: res.data?.interpretation ?? null, failed: Boolean(res.error || !res.data) });
    });
    return () => { live = false; };
  }, [threadId, enabled, key]);
  return enabled && read?.key === key ? { value: read.value, failed: read.failed } : { value: null, failed: false };
}

/**
 * The quote lines kept at the person's own price in this conversation, with the price list's price each can be
 * replaced with. Empty with the flag off or outside the covered channels, so the quote drawer is unchanged.
 */
export function useReplaceableLines(threadId: string | undefined, threadChannel: unknown, stamp: string): Map<string, PriceChoiceSums> {
  const workspace = useWorkspace();
  const channels = workspace.mode === 'real' ? workspace.data?.quoteKeepEditsChannels : undefined;
  const enabled = priceChoiceCovered(channels, threadChannel);
  const interpretation = useInterpretation(threadId, enabled, stamp);
  return replaceableLines(channels, threadChannel, interpretation.value);
}
