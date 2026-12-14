// The waiting draft when the customer writes again (flags PERSON_DRAFT_KEEP and THANKS_NO_REPLY, parts email and
// whatsapp; SQL docs/channels/person-draft-keep.sql, not applied until Lovable does). write-reply calls this only in
// job mode (an AI job for a new customer message), never for a person's own "Försök igen".
//
// When a customer message empties a non-empty draft, the trigger keeps its text in draft_person_holds (by_person when
// a person wrote or edited it), held at the customer message's created_at. A hold belongs to the current run when that
// customer message came after the company's last message; a hold a person made before "Försök igen" (another time)
// never does.
//
// - THANKS_NO_REPLY (both layers of _shared/thanks-only.ts agree): no model; the held draft (the AI's or a person's)
//   is put back, or an empty draft when there is none, with THANKS_WARNING. It is marked edited and needs_review, so
//   no automatic send takes it (estim_prepare_auto_send and the channel auto-reply skip an edited draft and a
//   reviewed one with warnings) while a person can still send it as it is (estim_prepare_send accepts an edited one).
// - PERSON_DRAFT_KEEP: a person's held text goes back into the draft (edited) and the AI's new text becomes the
//   suggestion in the hold (ai_text, ai_warnings, ai_at), which the composer offers.
//
// Missing table, failed reads or flags off: nothing is kept and write-reply runs as today.
import { featureChannelsForCompany, threadChannel, type EnvRead } from './feature-flag.ts';
import { THANKS_WARNING, thanksAgreed } from './thanks-only.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Edge client and the tests' fakes share this module
type Db = any;
export interface DraftHold { person_text: string; by_person: boolean; held_at: string; ai_text: string | null }
export interface KeepPlan { thanks: boolean; hold: DraftHold | null; person: string | null }
type Msg = { id?: string; from: string; text: string; created_at?: string };

export const NO_KEEP: KeepPlan = { thanks: false, hold: null, person: null };

/** Milliseconds of a Postgres timestamp; extra fraction digits are dropped so both sides parse alike. */
const ms = (value: unknown) => typeof value === 'string' ? Date.parse(value.replace(/(\.\d{3})\d+/, '$1')) : NaN;

/** True when the hold was made by a customer message that came after the company's last message. */
export function holdApplies(hold: Pick<DraftHold, 'held_at'>, messages: readonly Msg[]): boolean {
  const at = ms(hold.held_at);
  if (!Number.isFinite(at)) return false;
  const lastCompany = Math.max(-Infinity, ...messages.filter((m) => m.from === 'vv' || m.from === 'ai').map((m) => ms(m.created_at)).filter(Number.isFinite));
  return at > lastCompany && messages.some((m) => m.from === 'kund' && ms(m.created_at) === at);
}

/** The hold for this run, or null (none, not for this run, missing table or a failed read). */
export async function readHold(db: Db, companyId: string, threadId: string, messages: readonly Msg[]): Promise<DraftHold | null> {
  try {
    const res = await db.from('draft_person_holds').select('person_text,by_person,held_at,ai_text')
      .eq('thread_id', threadId).eq('company_id', companyId).maybeSingle();
    const row = res?.data as DraftHold | null | undefined;
    if (res?.error || !row || typeof row.person_text !== 'string' || !row.person_text.trim()) return null;
    return holdApplies(row, messages) ? { ...row, by_person: row.by_person === true } : null;
  } catch {
    return null;
  }
}

export interface PlanInput {
  env: EnvRead; db: Db; companyId: string; threadId: string;
  /** The draft's channel as write-reply reads it ('email', 'wa', 'sms'). */
  channel: unknown;
  messages: readonly Msg[]; interpretation: unknown; customerName?: string | null;
}

/** What write-reply does with the waiting draft. Flags off for the channel: NO_KEEP without any extra read. */
export async function draftKeepPlan(input: PlanInput): Promise<KeepPlan> {
  const part = threadChannel(input.channel);
  if (!part) return NO_KEEP;
  const [thanksList, keepList] = await Promise.all([
    featureChannelsForCompany(input.env, input.db, input.companyId, 'THANKS_NO_REPLY'),
    featureChannelsForCompany(input.env, input.db, input.companyId, 'PERSON_DRAFT_KEEP'),
  ]);
  const thanksOn = thanksList.includes(part), keepOn = keepList.includes(part);
  if (!thanksOn && !keepOn) return NO_KEEP;
  const thanks = thanksOn && thanksAgreed(input.interpretation, input.messages, input.customerName);
  if (!thanks && !keepOn) return NO_KEEP;
  const hold = await readHold(input.db, input.companyId, input.threadId, input.messages);
  return { thanks, hold, person: keepOn && hold?.by_person ? hold.person_text : null };
}

export interface ThanksResult { ok: boolean; text: string; warnings: string[]; needs_review: true; thanks_no_reply: true; restored: boolean }

/**
 * THANKS_NO_REPLY: puts the held draft back (or leaves an empty draft) with the warning; no model, nothing sent.
 * `ok` is false when the job is no longer running or the draft could not be saved.
 */
export async function restoreForThanks(db: Db, args: { companyId: string; threadId: string; jobId?: string | undefined; hold: DraftHold | null; variant: string; channel: string }): Promise<ThanksResult> {
  const text = args.hold?.person_text ?? '';
  const result: ThanksResult = { ok: false, text, warnings: [THANKS_WARNING], needs_review: true, thanks_no_reply: true, restored: Boolean(text) };
  if (args.jobId) {
    const job = await db.from('ai_jobs').select('state').eq('id', args.jobId).single();
    if (job.data?.state !== 'running') return result;
  }
  const saved = await db.from('drafts').update({ text, variant: args.variant, channel: args.channel, edited: Boolean(text),
    warnings: result.warnings, needs_review: true }).eq('thread_id', args.threadId).eq('company_id', args.companyId);
  if (saved.error) return result;
  // The hold has done its job; a failed delete leaves a row that the next customer message replaces.
  if (args.hold) await db.from('draft_person_holds').delete().eq('thread_id', args.threadId).eq('company_id', args.companyId);
  await db.from('threads').update({ status: 'svar' }).eq('id', args.threadId).eq('company_id', args.companyId);
  return { ...result, ok: true };
}

/**
 * PERSON_DRAFT_KEEP: the AI's text becomes the suggestion in the hold and the person's text stays in the draft. The
 * person's text is put back even when the suggestion cannot be stored; the returned error is the draft save's.
 */
export async function keepPersonDraft(db: Db, args: { companyId: string; threadId: string; person: string; suggestion: string; warnings: string[]; variant: string; channel: string }): Promise<{ error: { message: string } | null; suggestionSaved: boolean }> {
  const held = await db.from('draft_person_holds').update({ ai_text: args.suggestion.slice(0, 20000), ai_warnings: args.warnings, ai_at: new Date().toISOString() })
    .eq('thread_id', args.threadId).eq('company_id', args.companyId);
  const saved = await db.from('drafts').update({ text: args.person, variant: args.variant, channel: args.channel, edited: true,
    warnings: [], needs_review: true }).eq('thread_id', args.threadId).eq('company_id', args.companyId);
  return { error: saved.error ?? null, suggestionSaved: !held.error };
}
