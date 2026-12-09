// "Dra in offert": withdraws the sent quote of one message (flag QUOTE_PORTAL, off by default).
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import type { WithdrawResult } from './quote-withdraw';
import { withdrawSentQuoteForMessage } from './quote-withdraw.server';

export const withdrawSentQuote = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ messageId: z.string().uuid() }).parse(v);
  })
  .handler(async ({ data, context }): Promise<WithdrawResult> => withdrawSentQuoteForMessage(context.supabase, data.messageId));
