// What a case sees of a customer message (cases #362, cross-step rule 1). A message is stored in one case and may be
// linked to other cases of the same conversation (case_message_links, docs/channels/case-conversations.sql), with the
// customer's own words for each linked case (evidence: verbatim parts of the message).
//
//   stored in the case  -> the full text minus the evidence excerpts linked to other cases
//   linked to the case  -> only its evidence excerpts (the full text when a person linked it)
//   neither             -> null: the message does not concern this case
//
// Pure, no imports, so the Edge Functions and the app's tests share it. Owned by step 3 (interpretation); step 4
// (write-reply) uses it for the blocks of the other cases a message concerns.

export interface CaseLink { message_id: string; thread_id: string; evidence: string[]; linked_by: 'rule' | 'ai' | 'person' }

const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

export function caseMessageText(m: { id: string; thread_id: string; text: string }, caseId: string, links: readonly CaseLink[]): string | null {
  const own = links.filter(link => link.message_id === m.id);
  if (m.thread_id === caseId) {
    // Longest first, so an excerpt inside another one cannot leave half of the longer one behind.
    const elsewhere = own.filter(link => link.thread_id !== caseId).flatMap(link => link.evidence)
      .filter(e => typeof e === 'string' && e.trim() !== '').sort((a, b) => b.length - a.length);
    let text = m.text;
    for (const excerpt of elsewhere) text = text.split(excerpt).join(' ');
    if (!elsewhere.length) return m.text;
    const left = text.replace(/[ \t]{2,}/g, ' ').trim();
    // Everything the customer wrote here belongs to other cases.
    return hasWords(left) ? left : null;
  }
  const link = own.find(l => l.thread_id === caseId);
  if (!link) return null;
  if (link.linked_by === 'person') return m.text;
  // Only words that really are in the message; anything else is never shown as the customer's.
  const excerpts = link.evidence.filter(e => typeof e === 'string' && e.trim() !== '' && m.text.includes(e));
  return excerpts.length ? excerpts.join('\n') : null;
}
