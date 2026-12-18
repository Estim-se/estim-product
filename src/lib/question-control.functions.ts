import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

// QUESTION_CONTROL (test mode, parts email and whatsapp): the craftsman closes one question in "Frågor till kunden".
// Refuses while the flag is off for the channel (src/lib/question-control.server.ts checks it first, before any read).
export const editQuestion = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({
      threadId: z.string().uuid(), channel: z.enum(['email', 'whatsapp']), questionId: z.string().min(1).max(20),
      action: z.enum(['done', 'remove', 'answer']), answer: z.string().trim().min(1).max(300).optional(),
    }).refine(d => d.action !== 'answer' || Boolean(d.answer), 'answer').parse(v);
  })
  .handler(async ({ data, context }) => {
    const { editQuestionFor } = await import('./question-control.server');
    return editQuestionFor(context.supabase, data);
  });
