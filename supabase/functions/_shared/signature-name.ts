// Customer name from the signature (flag CUSTOMER_NAME_SIGNATURE, part email; docs/feature-flags.md). A new email
// customer is created with the sender's display name from the mail header, which is wrong when several people share
// a mailbox ("Dennis S" for a mail signed "Sara Lindqvist"). With the flag on for the company, interpret-request asks
// the model for the name the customer signs with and code decides whether to use it. No imports, so the Edge
// Functions and the app's tests share it.
//
// Never trust the model: the name must be written in the customer's latest message, near its end, look like a
// person's name, and differ from today's name. interpret-request only replaces the name while the customer row is
// untouched since the mail created it (updated_at = created_at), so a name a person has set is never overwritten and
// later mails from the same address never flip it.

export const SIGNATURE_NAME_FIELD = 'customer_signature_name';

export const SIGNATURE_NAME_RULE = `KUNDENS NAMN I SIGNATUREN:
- Om kunden skriver under sitt senaste meddelande med sitt namn, ange det i customer_signature_name exakt som det står.
- Lämna fältet tomt om det inte finns något namn, om det bara står ett företagsnamn, eller om namnet tillhör någon annan än den som skriver.`;

/** The interpretation tool with the extra field; the original tool object is not changed. */
export function withSignatureName<T extends { input_schema: Record<string, unknown> }>(tool: T): T {
  const properties = (tool.input_schema['properties'] ?? {}) as Record<string, unknown>;
  return {
    ...tool,
    input_schema: {
      ...tool.input_schema,
      properties: {
        ...properties,
        [SIGNATURE_NAME_FIELD]: { type: 'string', description: 'Namnet kunden skriver under sitt senaste meddelande med, exakt som det står. Tom sträng om det saknas.' },
      },
    },
  };
}

const norm = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const NAME = /^\p{L}[\p{L}'’.-]*(?: \p{L}[\p{L}'’.-]*){0,3}$/u;
/** How many of the last non-empty lines of the latest message a signature may be found in. */
const SIGNATURE_LINES = 8;

/**
 * The name to save, or null. `candidate` is the model's answer, `latestCustomer` the customer's latest message as
 * stored, `currentName` the customer's name today.
 */
export function signatureName(candidate: unknown, latestCustomer: string, currentName: string | null | undefined): string | null {
  if (typeof candidate !== 'string') return null;
  const name = candidate.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 60 || !NAME.test(name)) return null;
  if (currentName && norm(currentName) === norm(name)) return null;
  const tail = latestCustomer.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-SIGNATURE_LINES);
  const wanted = norm(name);
  // The name must stand on its own in a line (e.g. "Maria Ek" or "Mvh Maria Ek"), not inside a word.
  const found = tail.some(line => (` ${norm(line).replace(/[,!]/g, ' ')} `).includes(` ${wanted} `));
  return found ? name : null;
}

/** The fact shown with the conversation, so a person sees where the name came from. */
export function signatureNameFact(name: string, previous: string | null | undefined): string {
  return previous && previous.trim()
    ? `Kundnamnet hämtades från signaturen: ${name} (avsändarnamn i mejlet: ${previous.trim()})`
    : `Kundnamnet hämtades från signaturen: ${name}`;
}
