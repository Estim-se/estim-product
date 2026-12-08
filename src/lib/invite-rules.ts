// Invitation flow v2 (flag INVITE_FLOW_V2): browser-safe rules shared by the invitation page and the server.
// No network and no secrets here.
import { z } from 'zod';
import { assertBoundedInput } from './input-limits';
import { MIN_PASSWORD_LENGTH, INVITATION_DAYS } from './access-rules';

const token = z.string().regex(/^[0-9a-f]{64}$/i);
const password = z.string().min(MIN_PASSWORD_LENGTH).max(200);
const name = z.string().trim().min(1).max(100);

export const inviteTokenSchema = z.object({ token });
export const acceptNewSchema = z.object({ token, name, password });
export const acceptExistingSchema = z.object({ token, password });
// Only for a signed-in account without a password: it sets one now. An account with a password proves it instead.
export const acceptSignedInSchema = z.object({ token, name, password });

export function parseInviteToken(input: unknown) { assertBoundedInput(input); return inviteTokenSchema.parse(input); }
export function parseAcceptNew(input: unknown) { assertBoundedInput(input); return acceptNewSchema.parse(input); }
export function parseAcceptExisting(input: unknown) { assertBoundedInput(input); return acceptExistingSchema.parse(input); }
export function parseAcceptSignedIn(input: unknown) { assertBoundedInput(input); return acceptSignedInSchema.parse(input); }

export type InviteAccount = 'none' | 'unconfirmed' | 'passwordless' | 'password';

/** What the public inspect call tells the token holder. Never a user id. */
export type InspectResult =
  | { status: 'disabled' }
  | { status: 'invalid'; inviterName: string | null }
  | { status: 'member'; companyName: string; email: string }
  | { status: 'other_company'; email: string }
  | { status: 'pending'; email: string; companyName: string; inviterName: string | null; account: InviteAccount; platform: boolean; inviteeName?: string | null };

/** The database lookup (estim_invitation_lookup), as the server reads it. */
export interface InvitationLookup {
  status: 'invalid' | 'pending' | 'accepted' | 'revoked' | 'expired' | 'inactive';
  id?: string;
  company_id?: string;
  email?: string;
  role?: string;
  company_name?: string | null;
  inviter_name?: string | null;
  account?: InviteAccount;
  platform?: boolean;
  user_id?: string | null;
  membership?: 'none' | 'this' | 'other';
}
type Membership = 'none' | 'this' | 'other';

const STATUSES = new Set(['invalid', 'pending', 'accepted', 'revoked', 'expired', 'inactive']);
const ACCOUNTS = new Set(['none', 'unconfirmed', 'passwordless', 'password']);
const MEMBERSHIPS = new Set(['none', 'this', 'other']);

/** Reads the lookup's JSON defensively; anything unexpected counts as an invalid invitation. */
export function readLookup(value: unknown): InvitationLookup {
  if (!value || typeof value !== 'object') return { status: 'invalid' };
  const v = value as Record<string, unknown>;
  if (typeof v['status'] !== 'string' || !STATUSES.has(v['status'])) return { status: 'invalid' };
  if (v['status'] === 'invalid') return { status: 'invalid' };
  const str = (key: string) => (typeof v[key] === 'string' ? (v[key] as string) : undefined);
  const account = str('account'), membership = str('membership');
  if (!str('id') || !str('company_id') || !str('email') || !account || !ACCOUNTS.has(account) || !membership || !MEMBERSHIPS.has(membership)) return { status: 'invalid' };
  return {
    status: v['status'] as InvitationLookup['status'],
    id: str('id')!, company_id: str('company_id')!, email: str('email')!.toLowerCase(), role: str('role') ?? '',
    company_name: str('company_name') ?? null, inviter_name: str('inviter_name') ?? null,
    account: account as InviteAccount, platform: v['platform'] === true, user_id: str('user_id') ?? null,
    membership: membership as Membership,
  };
}

/** What the page may show for a lookup. Membership is checked before anything else is offered. */
export function inspectFromLookup(lookup: InvitationLookup): InspectResult {
  if (lookup.status === 'invalid') return { status: 'invalid', inviterName: null };
  if (lookup.membership === 'this' && (lookup.status === 'pending' || lookup.status === 'accepted')) return { status: 'member', companyName: lookup.company_name ?? '', email: lookup.email! };
  if (lookup.status !== 'pending') return { status: 'invalid', inviterName: lookup.inviter_name ?? null };
  if (lookup.membership === 'other') return { status: 'other_company', email: lookup.email! };
  return { status: 'pending', email: lookup.email!, companyName: lookup.company_name ?? '', inviterName: lookup.inviter_name ?? null, account: lookup.account!, platform: lookup.platform === true };
}

export type InvitationView =
  | { view: 'disabled' }
  | { view: 'invalid'; inviterName: string | null }
  | { view: 'wrong_account'; current: string; invited: string }
  | { view: 'member'; companyName: string }
  | { view: 'other_company'; email: string }
  | { view: 'signed_in'; companyName: string }
  | { view: 'new_account'; companyName: string; email: string }
  | { view: 'passwordless'; email: string }
  | { view: 'existing'; companyName: string; email: string; signedIn: boolean };

/**
 * Exactly one view, in this order: invalid, wrong account, already in this company, in another company, right account
 * signed in, new account, confirmed account without a password, existing account. `signedInEmail` is the browser's
 * session email or null; the server checks everything again on accept.
 */
export function chooseInvitationView(result: InspectResult, signedInEmail: string | null): InvitationView {
  if (result.status === 'disabled') return { view: 'disabled' };
  if (result.status === 'invalid') return { view: 'invalid', inviterName: result.inviterName };
  const invited = result.email;
  const current = signedInEmail?.trim().toLowerCase() || null;
  if (current && current !== invited) return { view: 'wrong_account', current, invited };
  if (result.status === 'member') return { view: 'member', companyName: result.companyName };
  if (result.status === 'other_company') return { view: 'other_company', email: result.email };
  // Signed in with a password: the current password is asked for anyway, so a password someone else chose never joins.
  if (current) return result.account === 'password' ? { view: 'existing', companyName: result.companyName, email: result.email, signedIn: true } : { view: 'signed_in', companyName: result.companyName };
  // A confirmed account never gets a password from the link alone, and a platform admin never takes the new-account path.
  if (result.platform && result.account !== 'password') return { view: 'passwordless', email: result.email };
  if (result.account === 'none' || result.account === 'unconfirmed') return { view: 'new_account', companyName: result.companyName, email: result.email };
  if (result.account === 'passwordless') return { view: 'passwordless', email: result.email };
  return { view: 'existing', companyName: result.companyName, email: result.email, signedIn: false };
}

/** The same invitation and token always give the same key, so a retried send never gives two mails. */
export function inviteIdempotencyKey(invitationId: string, tokenHash: string): string {
  return `invite:${invitationId}:${tokenHash.slice(0, 16)}`;
}

/**
 * How a failed send is handled. `not_sent`: the provider refused it or it was never attempted, so the new link can be
 * revoked. `unknown`: it may have gone out (timeout, 5xx, 409 while the same key is processed, no id, network).
 */
export function classifySendError(error: unknown): 'not_sent' | 'unknown' {
  const message = error instanceof Error ? error.message : '';
  if (['resend_disabled', 'resend_not_configured', 'resend_invalid_to', 'resend_empty_subject'].includes(message)) return 'not_sent';
  const status = /^resend_(\d{3})$/.exec(message);
  if (status) {
    const code = Number(status[1]);
    return code >= 400 && code < 500 && code !== 409 ? 'not_sent' : 'unknown';
  }
  return 'unknown';
}

export function cleanName(value: string | null | undefined): string | null {
  // Control characters (line breaks included) become spaces, so a name can never break the subject line.
  const spaced = Array.from(value ?? '', ch => (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f ? ' ' : ch)).join('');
  const trimmed = spaced.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  return Array.from(trimmed).slice(0, 80).join('');
}

/**
 * Plain-text parts of the invitation mail; the layout escapes every value. A new company's first owner gets a welcome;
 * otherwise the inviter is named only when given (the caller leaves it out for an admin outside the company).
 */
export function inviteEmailContent(input: { inviterName: string | null | undefined; companyName: string | null | undefined; link: string; newCompany?: boolean }) {
  const inviter = cleanName(input.inviterName), company = cleanName(input.companyName) ?? 'ett företag';
  const intro = input.newCompany
    ? `**${company}** har lagts upp i estim, och du är inbjuden som ägare.`
    : inviter ? `${inviter} har bjudit in dig till **${company}** i estim.` : `Du har blivit inbjuden till **${company}** i estim.`;
  const subject = `Inbjudan till ${company} i estim`;
  return {
    subject,
    preheader: intro.replace(/\*\*/g, ''),
    heading: input.newCompany ? 'Välkommen till estim' : 'Du har blivit inbjuden',
    paragraphs: [intro, `Öppna inbjudan för att gå med. Länken gäller i ${INVITATION_DAYS} dagar.`],
    button: { label: 'Öppna inbjudan', url: input.link },
    footer: 'Väntade du dig inte den här inbjudan kan du ignorera mejlet.',
    text: `${intro.replace(/\*\*/g, '')}\n\nÖppna inbjudan: ${input.link}\n\nLänken gäller i ${INVITATION_DAYS} dagar. Väntade du dig inte den här inbjudan kan du ignorera mejlet.`,
  };
}

export const INVITE_UNCERTAIN_MESSAGE = 'Osäkert om inbjudan kom fram. Skicka igen om den inte syns inom några minuter.';
export const INVITE_NOT_SENT_MESSAGE = 'Inbjudan kunde inte mejlas. Kontrollera e-postinställningarna och försök igen.';
export const INVITE_UNUSABLE_MESSAGE = 'Inbjudan kan inte användas. Ladda om sidan och försök igen.';
