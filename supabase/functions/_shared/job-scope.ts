// Job scope (flag JOB_SCOPE, parts email; docs/feature-flags.md). WhatsApp keeps several jobs apart inside one
// conversation: the interpretation says whether the latest message is a new request, a change or a follow-up
// (job_relation), only the active job is priced, earlier catalog choices are kept, work the customer has not asked for
// is left out for a person to check, and an address is saved only into an empty field. Those rules live once, in
// _shared/whatsapp-job.ts and WHATSAPP_INTERPRET_RULES / whatsappInterpretTool in _shared/prompts.ts. This flag lets
// another channel use the very same rules; nothing is copied, so a later change to them applies to every channel that
// has them, and turning the part on for every channel makes the systems one. WhatsApp always has them, unchanged.
// No imports, so the app's tests run it too.

/** The channels the flag can add; WhatsApp is not a part because it always has the rules. */
export const JOB_SCOPE_CHANNELS = ['email'] as const;

/** True when the thread's channel uses the job rules: WhatsApp always, email when the flag covers it. */
export function jobRulesOn(threadChannel: string | null | undefined, flagChannels: readonly string[]): boolean {
  if (threadChannel === 'wa') return true;
  return threadChannel === 'email' && flagChannels.includes('email');
}

const WHATSAPP_HEADING = 'WHATSAPP-REGLER FÖR TOLKNINGEN';

/**
 * The rules text for the thread: WhatsApp gets it exactly as written; another channel gets the same text with a
 * channel-neutral heading, so the model is not told it is reading WhatsApp.
 */
export function jobRulesText(rules: string, threadChannel: string | null | undefined): string {
  return threadChannel === 'wa' ? rules : rules.replace(WHATSAPP_HEADING, 'JOBBREGLER FÖR TOLKNINGEN');
}
