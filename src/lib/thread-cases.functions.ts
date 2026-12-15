// "Markera som avslutad" on a won case (flag CASES, part per thread channel; rules in src/lib/thread-cases.server.ts).
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import type { CompleteCaseResult } from './thread-cases';
import { completeCaseForThread } from './thread-cases.server';

export const completeCase = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ threadId: z.string().uuid(), channel: z.enum(['email', 'whatsapp']).default('email') }).parse(v);
  })
  .handler(async ({ data, context }): Promise<CompleteCaseResult> => completeCaseForThread(context.supabase, data.threadId, data.channel));
