import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';

// JOB_BANK (test mode, parts email and whatsapp): the company's list of work it does and does not do. Every function
// refuses while the flag is off (src/lib/job-bank.server.ts checks it first, before any read).
const answer = z.object({ name: z.string().trim().min(1).max(200), does: z.boolean(), notNow: z.boolean().optional() });

export const listJobBank = createServerFn({ method: 'GET' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { listJobBankFor } = await import('./job-bank.server');
    return listJobBankFor(context.supabase);
  });

export const saveJobBank = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ answers: z.array(answer).min(1).max(20), source: z.enum(['svar', 'manuell']) }).parse(v);
  })
  .handler(async ({ data, context }) => {
    const { saveJobBankFor } = await import('./job-bank.server');
    return saveJobBankFor(context.supabase, data);
  });

export const deleteJobBank = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ id: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    const { deleteJobBankFor } = await import('./job-bank.server');
    return deleteJobBankFor(context.supabase, data.id);
  });
