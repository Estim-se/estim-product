// Server flag PRICE_GAP_BOX (a channel list, empty by default), the same value the Edge Functions read
// (supabase/functions/_shared/price-gap.ts). loadWorkspace reports the covered channels so the app shows the price
// box only where write-reply saved "Pris saknas: X" instead of an AI draft. Empty means no box anywhere.
import { priceGapChannels, type PriceGapChannel } from '../../supabase/functions/_shared/price-gap';

export function priceGapChannelList(env: Record<string, string | undefined> = process.env): PriceGapChannel[] {
  return [...priceGapChannels(env['PRICE_GAP_BOX'])];
}
