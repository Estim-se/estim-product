// Plan item 16 (LOOK_FIXES part opened_label): the label beside a conversation's quote in real mode. Once the customer
// has decided it says the decision instead of "Öppnad"; an opened quote says "Öppnad" without the demo data's made-up
// count ("Öppnad 3 ggr" is a demo text: sent_quotes holds when a quote was first opened, not how many times).
import type { Thread } from '@/data/inbox';

const DECISIONS: Record<string, [string, string]> = {
  proceeded: ['Vill gå vidare', 'chip-sage'],
  accepted: ['Godkänd', 'chip-sage'],
  declined: ['Avböjd', 'chip-pink'],
};

/** The label for a sent or opened quote, or null when today's label applies. */
export function decisionStatus(t: Pick<Thread, 'status' | 'sentQuote'>): string[] | null {
  if (t.status !== 'skickad' && t.status !== 'oppnad') return null;
  const decided = t.sentQuote?.decision ? DECISIONS[t.sentQuote.decision] : undefined;
  if (decided) return [...decided];
  return t.status === 'oppnad' ? ['Öppnad', 'chip-pink'] : null;
}
