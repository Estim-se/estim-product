import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

export const closeOngoing = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => {
    assertBoundedInput(value);
    return z.object({ messageId: z.string().uuid(), item: z.string().regex(/^(?:visit|\d{1,4})$/), channel: z.enum(['email', 'whatsapp']) }).parse(value);
  })
  .handler(async ({ context, data }) => {
    const { closeOngoingFor } = await import('./ongoing.server');
    return closeOngoingFor(context.supabase, data);
  });
