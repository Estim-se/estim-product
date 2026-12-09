// What one sent quote message carried, for the Inbox box (flag SENT_QUOTE_VIEW, off by default).
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import type { SentQuoteForMessage } from './sent-quote';
import { loadSentQuoteForMessage } from './sent-quote-view.server';

export const getSentQuoteForMessage = createServerFn({ method: 'GET' })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ messageId: z.string().uuid() }).parse(v);
  })
  .handler(async ({ data, context }): Promise<SentQuoteForMessage> => loadSentQuoteForMessage(context.supabase, data.messageId));
