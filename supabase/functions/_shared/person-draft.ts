// The waiting draft when the customer writes again (flags PERSON_DRAFT_KEEP and THANKS_NO_REPLY, parts email and
// whatsapp; SQL docs/channels/person-draft-keep.sql, not applied until Lovable does). write-reply calls this only in
// job mode (an AI job for a new customer message), never for a person's own "Försök igen".
//
// When a customer message empties a non-empty draft, the trigger keeps its text in draft_person_holds (by_person when
// a person wrote or edited it), held at the customer message's created_at. A hold belongs to the current run when that
// customer message came after the company's last message; a hold a person made before "Försök igen" (another time)
// never does.
//
// - THANKS_NO_REPLY (both layers of _shared/thanks-only.ts agree) and a hold for this customer message: no model; the
//   held draft (the AI's waiting one or a person's text) is put back with the warnings it was held with (the column
//   draft_person_holds.warnings; none until that SQL exists), and nothing is shown to the craftsman about the thanks.
//   Nothing can then go out automatically. An AI draft that comes back with warnings is the AI's own (not edited,
//   needs_review): the send SQL refuses a reviewed draft that has a warning. Without warnings it is saved edited,
//   like a person's text always is: `edited` is the only other thing estim_prepare_auto_send,
//   estim_channel_autoreply_prepare_send and the channel auto-reply snapshot refuse (needs_review alone lets a draft
//   through). So such a restored AI draft counts as a person's text from then on: it is sent only by a person, and at
//   the next customer message PERSON_DRAFT_KEEP keeps it and offers the AI's new reply as a suggestion.
// - THANKS_NO_REPLY without a hold: when a quote already reached the customer nothing is written and the thread goes
//   back to "skickad", so it does not wait for the craftsman. Otherwise there is nothing to keep and write-reply runs
//   as today.
// - PERSON_DRAFT_KEEP: a person's held text goes back into the draft (edited) and the AI's new text becomes the
//   suggestion in the hold (ai_text, ai_warnings, ai_at), which the composer offers. When no reply could be written
//   (a price is missing or waits for a choice) the warnings wait in the hold too (ai_warnings, no ai_text) and never
//   on the person's draft: the price box and the price choice act only on an empty draft.
//
// Missing table, missing column, failed reads or flags off: nothing is kept and write-reply runs as today.
import { threadChannel, type FeatureChannel } from './feature-flag.ts';
import { thanksAgreed } from './thanks-only.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Edge client and the tests' fakes share this module
type Db = any;
export interface DraftHold { person_text: string; by_person: boolean; held_at: string; ai_text: string | null; warnings: string[] }
export interface KeepPlan {
  /** Both layers agree and a hold for this customer message exists: it is put back. */
  thanks: boolean;
  /** Both layers agree, with or without a hold. */
  agreed: boolean;
  hold: DraftHold | null;
  person: string | null;
}
type Msg = { id?: string; from: string; text: string; created_at?: string };

export const NO_KEEP: KeepPlan = { thanks: false, agreed: false, hold: null, person: null };

/** Milliseconds of a Postgres timestamp; extra fraction digits are dropped so both sides parse alike. */
const ms = (value: unknown) => typeof value === 'string' ? Date.parse(value.replace(/(\.\d{3})\d+/, '$1')) : NaN;

/** True when the hold was made by a customer message that came after the company's last message. */
export function holdApplies(hold: Pick<DraftHold, 'held_at'>, messages: readonly Msg[]): boolean {
  const at = ms(hold.held_at);
  if (!Number.isFinite(at)) return false;
  const lastCompany = Math.max(-Infinity, ...messages.filter((m) => m.from === 'vv' || m.from === 'ai').map((m) => ms(m.created_at)).filter(Number.isFinite));
  return at > lastCompany && messages.some((m) => m.from === 'kund' && ms(m.created_at) === at);
}

const HOLD_COLUMNS = 'person_text,by_person,held_at,ai_text';
/** A stored list of warnings; anything that is not a list of strings reads as none. */
const warningsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((w): w is string => typeof w === 'string') : []);

/** The hold for this run, or null (none, not for this run, missing table or a failed read). */
export async function readHold(db: Db, companyId: string, threadId: string, messages: readonly Msg[]): Promise<DraftHold | null> {
  try {
    // The warnings column comes with a later SQL (draft_person_holds.warnings); without it the hold has none.
    const query = (columns: string) => db.from('draft_person_holds').select(columns).eq('thread_id', threadId).eq('company_id', companyId).maybeSingle();
    let res = await query(`${HOLD_COLUMNS},warnings`);
    if (res?.error?.code === '42703') res = await query(HOLD_COLUMNS);
    const row = res?.data as (Omit<DraftHold, 'warnings'> & { warnings?: unknown }) | null | undefined;
    if (res?.error || !row || typeof row.person_text !== 'string' || !row.person_text.trim()) return null;
    const hold: DraftHold = { person_text: row.person_text, by_person: row.by_person === true, held_at: row.held_at, ai_text: row.ai_text ?? null, warnings: warningsOf(row.warnings) };
    return holdApplies(hold, messages) ? hold : null;
  } catch {
    return null;
  }
}

export interface PlanInput {
  /** The parts THANKS_NO_REPLY and PERSON_DRAFT_KEEP are on for here: write-reply's own flag reads, made for an AI job only. */
  thanksChannels: readonly FeatureChannel[]; keepChannels: readonly FeatureChannel[];
  db: Db; companyId: string; threadId: string;
  /** The draft's channel as write-reply reads it ('email', 'wa', 'sms'). */
  channel: unknown;
  messages: readonly Msg[]; interpretation: unknown; customerName?: string | null;
}

/**
 * What write-reply does with the waiting draft. Flags off for the channel: NO_KEEP without any extra read. Thanks
 * count as "put back" only with a hold for this customer message; without one (also when the table is missing, which
 * readHold reports as no hold) write-reply decides between a sent quote and today's flow.
 */
export async function draftKeepPlan(input: PlanInput): Promise<KeepPlan> {
  const part = threadChannel(input.channel);
  if (!part) return NO_KEEP;
  const thanksOn = input.thanksChannels.includes(part), keepOn = input.keepChannels.includes(part);
  if (!thanksOn && !keepOn) return NO_KEEP;
  const agreed = thanksOn && thanksAgreed(input.interpretation, input.messages, input.customerName);
  if (!agreed && !keepOn) return NO_KEEP;
  const hold = await readHold(input.db, input.companyId, input.threadId, input.messages);
  return { thanks: agreed && hold !== null, agreed, hold, person: keepOn && hold?.by_person ? hold.person_text : null };
}

export interface ThanksResult { ok: boolean; text: string; edited: boolean; warnings: string[]; needs_review: true; thanks_no_reply: true }

/**
 * THANKS_NO_REPLY: puts the held draft back; no model, nothing sent and nothing shown about the thanks. The draft is
 * saved for review with the warnings it was held with. A person's text, and an AI draft without warnings, is saved
 * edited: that is what keeps every automatic send from taking it later. An AI draft with its warnings is the AI's own.
 * The thread waits for the craftsman again, except a won case (CASES), which stays "vunnen". `ok` is false when the
 * job is no longer running or the draft could not be saved.
 */
export async function restoreForThanks(db: Db, args: { companyId: string; threadId: string; jobId?: string | undefined; hold: DraftHold; variant: string; channel: string; keepWon?: boolean | undefined }): Promise<ThanksResult> {
  const warnings = args.hold.warnings;
  const edited = args.hold.by_person || warnings.length === 0;
  const result: ThanksResult = { ok: false, text: args.hold.person_text, edited, warnings, needs_review: true, thanks_no_reply: true };
  if (args.jobId) {
    const job = await db.from('ai_jobs').select('state').eq('id', args.jobId).single();
    if (job.data?.state !== 'running') return result;
  }
  const saved = await db.from('drafts').update({ text: result.text, variant: args.variant, channel: args.channel, edited,
    warnings, needs_review: true }).eq('thread_id', args.threadId).eq('company_id', args.companyId);
  if (saved.error) return result;
  // The hold has done its job; a failed delete leaves a row that the next customer message replaces.
  await db.from('draft_person_holds').delete().eq('thread_id', args.threadId).eq('company_id', args.companyId);
  await setStatus(db, args, 'svar');
  return { ...result, ok: true };
}

/** The thread's status for write-reply's own saves, on the thread of this company only; a won case (CASES) keeps "vunnen". */
async function setStatus(db: Db, args: { threadId: string; companyId: string; keepWon?: boolean | undefined }, status: 'svar' | 'skickad'): Promise<{ error: { message: string } | null }> {
  const update = db.from('threads').update({ status }).eq('id', args.threadId).eq('company_id', args.companyId);
  return args.keepWon ? update.neq('status', 'vunnen') : update;
}

/**
 * True when a company or AI message that reached the customer carried the quote, i.e. has an "Offert…" attachment: the
 * app's own rule for a sent quote (quoteState in src/lib/ui-status.ts). A failed read is never taken for a sent quote.
 */
export async function quoteSentToCustomer(db: Db, companyId: string, threadId: string): Promise<boolean> {
  try {
    const res = await db.from('messages').select('attachments').eq('company_id', companyId).eq('thread_id', threadId)
      .eq('delivery_status', 'sent').in('from', ['vv', 'ai']);
    if (res?.error || !Array.isArray(res?.data)) return false;
    return res.data.some((m: { attachments?: unknown } | null) => Array.isArray(m?.attachments) && m.attachments.some((a: unknown) => typeof a === 'string' && a.startsWith('Offert')));
  } catch {
    return false;
  }
}

/**
 * THANKS_NO_REPLY without a hold, a quote already sent: nothing is written. The thread goes back to "skickad", the
 * status estim_finish_send gives it when the company's reply is delivered, so it does not wait for the craftsman; the
 * customer's message stays as stored, and a won case (CASES) stays "vunnen". False when the job is no longer running
 * or the status could not be saved.
 */
export async function leaveAsSent(db: Db, args: { companyId: string; threadId: string; jobId?: string | undefined; keepWon?: boolean | undefined }): Promise<boolean> {
  if (args.jobId) {
    const job = await db.from('ai_jobs').select('state').eq('id', args.jobId).single();
    if (job.data?.state !== 'running') return false;
  }
  return !(await setStatus(db, args, 'skickad')).error;
}

/**
 * PERSON_DRAFT_KEEP: the person's held text goes back into the draft and the AI's text becomes the suggestion in the
 * hold. With `suggestion` null no reply was written (the price box or the price choice waited): only the warnings are
 * stored, so they are shown with the hold and never on a draft the boxes cannot act on. The person's text is put back
 * even when the suggestion cannot be stored; the returned error is the draft save's.
 */
export async function keepPersonDraft(db: Db, args: { companyId: string; threadId: string; person: string; suggestion: string | null; warnings: string[]; variant: string; channel: string }): Promise<{ error: { message: string } | null; suggestionSaved: boolean }> {
  const held = await db.from('draft_person_holds').update({ ai_warnings: args.warnings, ai_at: new Date().toISOString(),
    ...(args.suggestion === null ? {} : { ai_text: args.suggestion.slice(0, 20000) }) })
    .eq('thread_id', args.threadId).eq('company_id', args.companyId);
  const saved = await db.from('drafts').update({ text: args.person, variant: args.variant, channel: args.channel, edited: true,
    warnings: [], needs_review: true }).eq('thread_id', args.threadId).eq('company_id', args.companyId);
  return { error: saved.error ?? null, suggestionSaved: !held.error };
}
