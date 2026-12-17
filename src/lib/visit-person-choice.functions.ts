import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

export const rejectVisit = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => {
    assertBoundedInput(value);
    return z.object({ threadId: z.string().uuid(), channel: z.enum(['email', 'whatsapp']), scope: z.string().min(1).max(30000) }).parse(value);
  })
  .handler(async ({ context, data }) => {
    const { rejectVisitFor } = await import('./visit-person-choice.server');
    return rejectVisitFor(context.supabase, data);
  });