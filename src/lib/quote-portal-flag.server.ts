import { isQuotePortalFlagOn } from './quote-portal';

/** Server-only check for QUOTE_PORTAL (off by default). */
export function quotePortalEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return isQuotePortalFlagOn(env['QUOTE_PORTAL']);
}

export function portalAppUrl(env: Record<string, string | undefined> = process.env): string {
  const configured = (env['APP_URL'] ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+$/i.test(configured) ? configured : 'https://app.estim.se';
}
