// Invitation mails in estim's card layout (flag INVITE_MAIL_CARD, off by default; off keeps today's mail exactly).
// Two mails, as designed: the owner a company is created for is invited by estim ("Du är inbjuden till estim"); every
// other person is invited to the company by a person ("Du är inbjuden till {Företag}"). Plain text in, escaped by the
// layout; names pass through the same cleaning as today's mail.
import { INVITATION_DAYS } from './access-rules';
import { cardMailHtml, cardMailText, type CardMail } from './email-card';
import { cleanName } from './invite-rules';

export const inviteMailCardEnabled = (env: Record<string, string | undefined> = process.env) =>
  (env['INVITE_MAIL_CARD'] ?? '').trim().toLowerCase() === 'true';

export interface InviteCardInput {
  inviterName: string | null | undefined;
  companyName: string | null | undefined;
  role: 'ägare' | 'användare';
  /** The first owner of a company created in the admin panel: invited by estim, not by a person. */
  newCompany?: boolean;
  link: string;
  /** App origin, for the logo images. */
  appUrl: string;
}

/** What the product is for, after the invitation line. */
const ESTIM_PITCH = 'Där samlar ni förfrågningar och offerter på ett ställe.';
/** Pitch of the tender-only product. Kept for that product's invitations; no estim mail uses it. */
const ANBUD_PITCH = 'Där räknar ni anbud tillsammans, post för post.';

const clean = (value: string | null | undefined) => cleanName(value)?.replace(/\*/g, '') || null;

function card(input: InviteCardInput, pitch: string): { subject: string; card: CardMail } {
  const company = clean(input.companyName) ?? 'ett företag';
  const inviter = input.newCompany ? null : clean(input.inviterName);
  const rows: [string, string][] = [
    ['Företag', company],
    ['Din roll', input.role === 'ägare' ? 'Ägare' : 'Användare'],
  ];
  let heading: string, intro: string;
  if (input.newCompany) {
    heading = 'Du är inbjuden till estim';
    intro = `**${company}** har lagts upp i estim, och du är inbjuden som ägare. ${pitch}`;
    rows.push(['Inbjuden av', 'estim']);
  } else {
    heading = `Du är inbjuden till ${company}`;
    intro = inviter
      ? `**${inviter}** har bjudit in dig till företagets konto i estim. ${pitch}`
      : `Du har blivit inbjuden till företagets konto i estim. ${pitch}`;
    if (inviter) rows.push(['Inbjuden av', inviter]);
  }
  return {
    subject: `Inbjudan till ${company} i estim`,
    card: {
      preheader: intro.replace(/\*\*/g, ''),
      heading,
      intro: [intro],
      sections: [{ kind: 'rows', rows }],
      button: { label: 'Öppna inbjudan', url: input.link },
      buttonNote: `Länken gäller i ${INVITATION_DAYS} dagar`,
      fallbackLink: true,
      footer: ['Väntade du dig inte den här inbjudan kan du ignorera mejlet.', 'estim · estim.se'],
      appUrl: input.appUrl,
    },
  };
}

/** The estim invitation mail (sent by sendInvitation when INVITE_MAIL_CARD is on). */
export const inviteCard = (input: InviteCardInput) => card(input, ESTIM_PITCH);

/**
 * The same mail for the tender-only product ("Där räknar ni anbud tillsammans, post för post."). Not linked to any
 * invitation: nothing in estim sends it.
 */
export const anbudInviteCard = (input: InviteCardInput) => card(input, ANBUD_PITCH);

/** Subject, HTML and plain text of the estim invitation mail in the card layout. */
export function inviteCardMail(input: InviteCardInput): { subject: string; html: string; text: string } {
  const { subject, card: c } = inviteCard(input);
  return { subject, html: cardMailHtml(c), text: cardMailText(c) };
}
