import { isQuoteDeliveryFlagOn } from './quote-delivery-flag';

/** Server-only check for QUOTE_DELIVERY (off by default). */
export function quoteDeliveryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return isQuoteDeliveryFlagOn(env['QUOTE_DELIVERY']);
}
