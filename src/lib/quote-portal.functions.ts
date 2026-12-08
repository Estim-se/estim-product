// Public (unauthenticated) server functions for /offert/$token (M3, flag QUOTE_PORTAL, off by default).
// Token is 64-hex (256 bits) hashed with SHA-256 on the server; customer phone/email are never returned to the browser.
import { createServerFn } from '@tanstack/react-start';
import { getRequestHeader } from '@tanstack/react-start/server';
import { z } from 'zod';
import { assertBoundedInput } from './input-limits';
import { PORTAL_TOKEN_RE, type PortalDecision, type PortalQuoteView } from './quote-portal';
import { quotePortalEnabled } from './quote-portal-flag.server';

const tokenSchema = z.object({
  token: z.string().regex(PORTAL_TOKEN_RE),
});

const decideSchema = z.object({
  token: z.string().regex(PORTAL_TOKEN_RE),
  decision: z.enum(['accepted', 'proceeded', 'declined']),
  name: z.string().trim().max(120).optional().nullable(),
  addOn: z.boolean().optional(),
  owners: z.union([z.literal(1), z.literal(2)]).optional(),
  reason: z.string().trim().max(1000).optional().nullable(),
});

export const getPortalQuote = createServerFn({ method: 'POST' })
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return tokenSchema.parse(v);
  })
  .handler(async ({ data }): Promise<{ enabled: boolean; status: 'invalid' | 'ok'; view?: PortalQuoteView }> => {
    if (!quotePortalEnabled()) return { enabled: false, status: 'invalid' };
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const { lookupPortalQuote } = await import('./quote-portal.server');
    const found = await lookupPortalQuote(supabaseAdmin, data.token, { markOpened: true });
    if (found.status === 'invalid') return { enabled: true, status: 'invalid' };
    return { enabled: true, status: 'ok', view: found.view };
  });

export const decidePortalQuote = createServerFn({ method: 'POST' })
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return decideSchema.parse(v);
  })
  .handler(
    async ({ data }): Promise<{ ok: true; decision: PortalDecision; view: PortalQuoteView } | { ok: false; reason: string }> => {
      if (!quotePortalEnabled()) return { ok: false, reason: 'disabled' };
      const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
      const { submitPortalDecision } = await import('./quote-portal.server');
      const forwarded = getRequestHeader('x-forwarded-for') ?? getRequestHeader('cf-connecting-ip') ?? null;
      const ip = forwarded ? forwarded.split(',')[0]?.trim() ?? null : null;
      return submitPortalDecision(supabaseAdmin, {
        token: data.token,
        decision: data.decision,
        name: data.name ?? null,
        choice:
          data.addOn !== undefined || data.owners !== undefined
            ? { addOn: Boolean(data.addOn), owners: data.owners === 2 ? 2 : 1 }
            : null,
        reason: data.reason ?? null,
        ip,
      });
    },
  );
