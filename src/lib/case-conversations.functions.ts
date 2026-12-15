import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import type { CaseActionResult } from './case-conversations';

// Cases in one conversation (flag CASES, part per thread channel; src/lib/case-conversations.server.ts checks the part
// first, before any read): the per-message menu and the choice box. Each answer is a CaseActionResult the browser
// words in Swedish; nothing here sends anything to the customer.
const channel = z.enum(['email', 'whatsapp']);
const id = z.string().uuid();

export const moveCaseMessageFn = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ threadId: id, messageId: id, targetId: id, channel }).parse(v);
  })
  .handler(async ({ data, context }): Promise<CaseActionResult> => {
    const { moveCaseMessage } = await import('./case-conversations.server');
    return moveCaseMessage(context.supabase, data);
  });

export const linkCaseMessageFn = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ threadId: id, messageId: id, caseId: id, on: z.boolean(), channel }).parse(v);
  })
  .handler(async ({ data, context }): Promise<CaseActionResult> => {
    const { linkCaseMessage } = await import('./case-conversations.server');
    return linkCaseMessage(context.supabase, data);
  });

export const newCaseFromMessageFn = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ threadId: id, messageId: id, channel }).parse(v);
  })
  .handler(async ({ data, context }): Promise<CaseActionResult> => {
    const { newCaseFromMessage } = await import('./case-conversations.server');
    return newCaseFromMessage(context.supabase, data);
  });

export const chooseCaseFn = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ threadId: id, choice: z.enum(['samma', 'eget', 'fraga']), channel }).parse(v);
  })
  .handler(async ({ data, context }): Promise<CaseActionResult> => {
    const { chooseCase } = await import('./case-conversations.server');
    return chooseCase(context.supabase, data);
  });

