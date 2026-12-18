import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

const target = { threadId: z.string().uuid(), channel: z.enum(['email', 'whatsapp']) };

export const getQuoteJobName = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => { assertBoundedInput(value); return z.object(target).parse(value); })
  .handler(async ({ context, data }) => {
    const { readQuoteJobName } = await import('./quote-job-name.server');
    return readQuoteJobName(context.supabase, data);
  });

export const setQuoteJobName = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => { assertBoundedInput(value); return z.object({ ...target, name: z.string().max(400) }).parse(value); })
  .handler(async ({ context, data }) => {
    const { saveQuoteJobName } = await import('./quote-job-name.server');
    return saveQuoteJobName(context.supabase, data);
  });
