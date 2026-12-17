// Server side of QUESTION_CONTROL (parts email and whatsapp; docs/feature-flags.md, SQL docs/channels/question-control.sql):
// a signed-in member closes one question of the conversation's saved list. The flag part is checked first; the write
// is one atomic database function under the member's own access that can change nothing but that question. A missing
// function (SQL not applied) answers "missing", so the box changes nothing.
import { requireFeaturePart } from './test-company.server';
import type { FeatureChannel } from '../../supabase/functions/_shared/feature-flag';
import type { SupabaseClient } from '@supabase/supabase-js';

type Env = Record<string, string | undefined>;
const MISSING = new Set(['42883', 'PGRST202']);

export type QuestionEdit = { threadId: string; channel: FeatureChannel; questionId: string; action: 'done' | 'remove' | 'answer'; answer?: string | undefined };
export type QuestionEditOutcome = { ok: true } | { ok: false; reason: string };

export async function editQuestionFor(db: unknown, input: QuestionEdit, env: Env = process.env): Promise<QuestionEditOutcome> {
  await requireFeaturePart(db, 'QUESTION_CONTROL', input.channel, env);
  const client = db as SupabaseClient;
  const row = await client.from('threads').select('channel').eq('id', input.threadId).maybeSingle();
  const stored = (row.data as { channel?: unknown } | null)?.channel;
  if (row.error || !row.data || (stored === 'wa' ? 'whatsapp' : stored) !== input.channel) return { ok: false, reason: 'invalid' };
  const res = await client.rpc('estim_question_list_edit', { tid: input.threadId, qid: input.questionId, action: input.action, answer: input.action === 'answer' ? (input.answer ?? '') : null });
  if (res.error) return { ok: false, reason: MISSING.has(res.error.code ?? '') ? 'missing' : 'failed' };
  const out = res.data as { ok?: unknown; reason?: unknown } | null;
  return out?.ok === true ? { ok: true } : { ok: false, reason: typeof out?.reason === 'string' ? out.reason : 'failed' };
}
