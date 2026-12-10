// Member removal v2 (flag MEMBER_REMOVAL_V2, off by default): browser-safe rules for what removing someone does to
// the company mailbox, and what the confirmation and the information mail say. No network and no secrets here.

/** What the server tells the confirmation before a removal. Never a grant id or a provider detail. */
export type RemovalPreview =
  | { enabled: false }
  | {
      enabled: true;
      /** The company mailbox, only when the person being removed connected it. */
      mailbox: { address: string; ownAddress: boolean } | null;
      samtal: { numbers: number; providerAccounts: number };
    };

const same = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

/**
 * The mailbox follows the person only when it is their own login address; a mailbox someone else connected, or the
 * company's shared address, stays. A mailbox that is already disconnected (status revoked) is no longer the company's
 * mailbox: its row is kept for a later reconnect, but a removal neither mentions nor touches it.
 */
export function mailboxOnRemoval(connection: { email: string; connected_by: string | null; status?: string | null } | null, person: { id: string; email: string | null }) {
  if (!connection || connection.status === 'revoked' || connection.connected_by !== person.id) return null;
  return { address: connection.email.trim().toLowerCase(), ownAddress: same(connection.email, person.email) };
}

/** The confirmation text; `name` is the person's display name or address. */
export function removalConfirmText(name: string, preview: RemovalPreview): string {
  const parts = [`Ta bort ${name} från företaget?`];
  if (!preview.enabled) return parts[0]!;
  if (preview.mailbox?.ownAddress) parts.push(`E-posten ${preview.mailbox.address} kopplas också från.`);
  else if (preview.mailbox) parts.push(`${name} kopplade företagets e-post ${preview.mailbox.address}. Vill du koppla från den gör du det under Kanaler.`);
  const { numbers, providerAccounts } = preview.samtal;
  if (numbers || providerAccounts) parts.push(`Personens Samtal-nummer (${numbers}) och leverantörskonton (${providerAccounts}) tas också bort.`);
  return parts.join('\n\n');
}

export const disconnectFailedNotice = (address: string) => `E-posten ${address} kunde inte kopplas från. En ägare kan koppla från den under Kanaler.`;

/**
 * The information mail to the removed person, in estim's mail layout without any link. Plain text; the layout escapes
 * it, and **x** marks bold (stripped for the text version). A company name containing ** loses only the bold.
 */
export function removalMailContent(input: { companyName: string | null; address: string; disconnected: boolean }) {
  const named = input.companyName?.trim().replaceAll('*', '') || null;
  const company = named ?? 'företaget';
  const intro = `Du har tagits bort från **${company}** i estim.`;
  const paragraphs = input.disconnected
    ? [intro, `E-posten ${input.address} som du kopplade är nu bortkopplad, och estim tar inte längre emot mejl från den.`]
    : [intro, `E-posten ${input.address} som du kopplade ligger kvar hos företaget.`, 'Vill du ta bort estims åtkomst till den kan du göra det i ditt Google- eller Microsoft-konto, under appar och tjänster med åtkomst till kontot.'];
  return {
    subject: input.disconnected ? 'Din e-post är bortkopplad från estim' : 'Om e-posten du kopplade till estim',
    heading: input.disconnected ? 'Din e-post är bortkopplad' : 'Om e-posten du kopplade',
    preheader: `Du har tagits bort från ${company} i estim.`,
    pill: input.disconnected ? { text: 'Bortkopplad', tone: 'green' as const } : { text: 'Information', tone: 'amber' as const },
    paragraphs,
    rows: [
      ...(named ? [['Företag', named] as [string, string]] : []),
      ['Brevlåda', input.address],
      ['Status', input.disconnected ? 'Bortkopplad' : 'Kvar hos företaget'],
    ] as [string, string][],
    footer: 'Har du frågor? Kontakta estim på support@estim.se.',
  };
}

/** The text version of the information mail: the paragraphs without bold markers. */
export function removalMailText(paragraphs: string[]): string {
  return paragraphs.map(p => p.replaceAll('**', '')).join('\n\n');
}
