// QUOTE_JOB_NAME (parts email/whatsapp, off by default): the quote's "Uppdrag" names the job the quote is about (the
// interpretation's job title) instead of the conversation's first subject, which can be an earlier job's.
const PREFIX = /^(?:\s*(?:re|sv|fw|fwd|vb)\s*:\s*)+/i;

/** The interpretation's job title when there is one; else today's thread job without "Re:"-style prefixes. */
export function quoteJobName(title: unknown, threadJob: string | null | undefined): string {
  const own = typeof title === 'string' ? title.trim() : '';
  if (own) return own.slice(0, 200);
  return (threadJob ?? '').replace(PREFIX, '').trim() || (threadJob ?? '');
}

export const JOB_NAME_MAX = 120;
/** What a person typed as the quote's name: one line, single spaces, at most JOB_NAME_MAX. Empty means the automatic name. */
export function cleanJobName(typed: string): string {
  return typed.replace(/\s+/g, ' ').trim().slice(0, JOB_NAME_MAX).trim();
}
/** The person's name when there is one, else the automatic name. */
export function chosenJobName(person: unknown, title: unknown, threadJob: string | null | undefined): string {
  const own = typeof person === 'string' ? cleanJobName(person) : '';
  return own || quoteJobName(title, threadJob);
}
