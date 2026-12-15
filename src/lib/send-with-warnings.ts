// Send with warnings (flag SEND_WITH_WARNINGS, parts email and whatsapp; SQL in docs/channels/send-with-warnings.sql).
// A draft that waits for review (needs_review with warnings) no longer locks Skicka for a person: sending it is the
// person's approval of what the AI wrote. The AI still never sends such a reply itself; the functions that reserve an
// automatic send are unchanged. With the part off, or without the SQL, everything is as today.
import { featurePartVisible } from './feature-flag';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';

/** Everything the box says in this mode (Swedish, no en dash). */
export const SEND_WITH_WARNINGS_TEXT = {
  // Ends the warning lines where a person may send the draft as it is. The lines above say what to check, not that the
  // reply waits for the person, so this says that: it is written for someone who never saw a locked button.
  open: 'Det här svaret skickas inte automatiskt. Skicka det själv när du har kontrollerat punkterna ovan.',
} as const;

/** True when a person may send a draft that waits for review in this conversation: the flag's part for its channel. */
export function sendWithWarningsOn(workspace: unknown, channel: unknown): boolean {
  const part = threadChannel(channel);
  return part !== null && featurePartVisible(workspace as Parameters<typeof featurePartVisible>[0], 'SEND_WITH_WARNINGS', part);
}
