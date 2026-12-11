// Server flag QUOTE_KEEP_EDITS (a channel list, empty by default), the same value the Edge Functions read
// (supabase/functions/_shared/quote-merge.ts). loadWorkspace reports the covered channels so the app shows the price
// choice box and the "Ersätt" button only where the Edge Functions keep hand edits. Empty means neither anywhere.
import { quoteKeepEditsChannels, type QuoteKeepEditsChannel } from '../../supabase/functions/_shared/quote-merge';

export function quoteKeepEditsChannelList(env: Record<string, string | undefined> = process.env): QuoteKeepEditsChannel[] {
  return [...quoteKeepEditsChannels(env['QUOTE_KEEP_EDITS'])];
}
