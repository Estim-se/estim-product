// Which drafts a person wrote from an empty box (plan item 11). The drafts table does not say who wrote a text, so the
// browser remembers the conversations for this tab; the mark is dropped when the AI writes the draft again. Display
// only (flag OWN_DRAFT_NO_LABEL): such a draft shows no "Väntar på dig".
const KEY = 'estim:own-drafts';

function read(): string[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
function write(ids: string[]) {
  try { sessionStorage.setItem(KEY, JSON.stringify(ids.slice(-200))); } catch { /* storage off: the mark lasts until the next read */ }
}

export const isOwnDraft = (threadId: string): boolean => read().includes(threadId);
export function markOwnDraft(threadId: string) {
  const ids = read();
  if (!ids.includes(threadId)) write([...ids, threadId]);
}
export function forgetOwnDraft(threadId: string) {
  const ids = read();
  if (ids.includes(threadId)) write(ids.filter(id => id !== threadId));
}

/** Whether typing `next` into a draft that holds `current` starts a person's own text: the box was empty and the AI is not writing. */
export const startsOwnDraft = (current: { text: string; busy?: boolean | undefined } | undefined, next: string): boolean =>
  Boolean(current && !current.busy && !current.text.trim() && next.trim());
