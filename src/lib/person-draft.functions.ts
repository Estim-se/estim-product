import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

// PERSON_DRAFT_KEEP (test mode, parts email and whatsapp): the composer's choice between a person's kept text and the
// AI's suggestion, and the hold before "Försök igen". Both refuse while the flag is off for the channel
// (src/lib/person-draft.server.ts checks it first, before any read).
const channel = z.enum(['email', 'whatsapp']);

export const chooseDraftHold = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ threadId: z.string().uuid(), channel, keep: z.enum(['ai', 'discard', 'person']) }).parse(v);
  })
  .handler(async ({ data, context }) => {
    const { chooseDraftHoldFor } = await import('./person-draft.server');
    return chooseDraftHoldFor(context.supabase, data);
  });

export const keepDraftHold = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid(), channel }).parse(v); })
  .handler(async ({ data, context }) => {
    const { keepDraftHoldFor } = await import('./person-draft.server');
    return keepDraftHoldFor(context.supabase, data);
  });
