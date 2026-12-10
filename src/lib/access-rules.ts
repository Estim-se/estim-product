import { z } from 'zod';
import { assertBoundedInput } from './input-limits';
import { inviteeNameField } from './invitee-name';

export const INVITATION_DAYS = 7;
export const MIN_PASSWORD_LENGTH = 10;
export const roleSchema = z.enum(['ägare', 'användare']);
export const loginSchema = z.object({ email: z.string().trim().max(254).email(), password: z.string().min(MIN_PASSWORD_LENGTH).max(200) });
export function parseLogin(input: unknown) { assertBoundedInput(input); return loginSchema.parse(input); }
export const managementSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('company'), name: z.string().trim().min(1).max(200), email: z.string().trim().max(254).email() }),
  z.object({ kind: z.literal('active'), companyId: z.string().uuid(), active: z.boolean() }),
  z.object({ kind: z.literal('disconnect-email'), companyId: z.string().uuid() }),
  z.object({ kind: z.literal('delete-company'), companyId: z.string().uuid(), confirmName: z.string().trim().min(1).max(200) }),
  z.object({ kind: z.literal('invite'), companyId: z.string().uuid(), email: z.string().trim().max(254).email(), role: roleSchema, name: inviteeNameField.optional() }),
  z.object({ kind: z.literal('revoke'), companyId: z.string().uuid(), id: z.string().uuid() }),
  z.object({ kind: z.literal('resend'), companyId: z.string().uuid(), id: z.string().uuid() }),
  z.object({ kind: z.literal('member'), companyId: z.string().uuid(), userId: z.string().uuid(), role: roleSchema.nullable() }),
]);
export type ManagementInput = z.infer<typeof managementSchema>;
export function parseManagement(input: unknown) { assertBoundedInput(input); return managementSchema.parse(input); }
export const acceptSchema = z.object({ token: z.string().min(64).max(64), name: z.string().trim().min(1).max(100), password: z.string().min(MIN_PASSWORD_LENGTH).max(200) });
export function parseAccept(input: unknown) { assertBoundedInput(input); return acceptSchema.parse(input); }
export function invitationStatus(inv: { accepted_at: string | null; revoked_at: string | null; expires_at: string }, now = Date.now()) {
  if (inv.accepted_at) return 'Accepterad';
  if (inv.revoked_at) return 'Återkallad';
  if (new Date(inv.expires_at).getTime() <= now) return 'Utgången';
  return 'Skickad';
}
export function canManageCompany(platform: boolean, membership: { company_id: string; role: string } | null, companyId: string) {
  return platform || (membership?.company_id === companyId && membership.role === 'ägare');
}

export const ALREADY_MEMBER_MESSAGE = 'Adressen tillhör redan ett företag i estim.';
// A new sender lands in junk folders (Outlook especially) until it has a reputation; the inviter can tell the person.
export const INVITE_JUNK_HINT = 'Hittar personen den inte inom några minuter, be dem kolla skräpposten.';
/** What the team and admin views say after a saved change; an invitation mail gets the junk-folder hint. */
export function savedChangeMessage(input: ManagementInput, notice = ''): string {
  const extra = notice ? ` ${notice}` : '';
  if (input.kind === 'invite') return `Inbjudan är skickad till ${input.email.trim().toLowerCase()}. ${INVITE_JUNK_HINT}${extra}`;
  if (input.kind === 'resend') return `Inbjudan är skickad igen. ${INVITE_JUNK_HINT}${extra}`;
  if (input.kind === 'company') return `Företaget är skapat och inbjudan är skickad till ${input.email.trim().toLowerCase()}. ${INVITE_JUNK_HINT}${extra}`;
  if (input.kind === 'delete-company') return `Företaget är permanent raderat.${extra}`;
  return `Ändringen är sparad.${extra}`;
}
/** Swedish text for the exceptions raised by the access SQL functions. Unknown errors get the caller's fallback. */
const ACCESS_ERRORS: Record<string, string> = {
  'Already a member': ALREADY_MEMBER_MESSAGE,
  'Last owner': 'Företaget måste ha minst en ägare.',
  'Not allowed': 'Du saknar behörighet.',
  'Invalid member': 'Personen är inte längre medlem.',
};
export function accessErrorMessage(error: { message?: string } | null | undefined, fallback: string): string {
  const known = ACCESS_ERRORS[(error?.message ?? '').trim()];
  return known ?? fallback;
}

export const PROVIDER_CALL_REMOVAL_MESSAGE = 'Personen har samtal som kommit in via telefonileverantören och kan inte tas bort just nu. Kontakta estim på support@estim.se.';
/**
 * Removing a member with calls from a webhook telephony provider is stopped by Samtal's binding trigger
 * (provider_call_tenant_mismatch, issue #120) and nothing changes; the owner is told why instead of a generic error.
 */
export function memberChangeErrorMessage(error: { message?: string } | null | undefined, removing: boolean): string {
  if (removing && (error?.message ?? '').trim() === 'provider_call_tenant_mismatch') return PROVIDER_CALL_REMOVAL_MESSAGE;
  return accessErrorMessage(error, 'Ändringen kunde inte sparas.');
}

/** Who may sign in: a platform admin always (whatever their company's state), anyone else only with an active company. */
export function loginAllowed(platform: boolean, companyActive: boolean): boolean {
  return platform || companyActive;
}
/**
 * A platform admin whose own company is deactivated gets the workspace of an admin without a company (administration
 * only, no company data) instead of a failed read. `activeCompany` is my_company(): null when the company is inactive.
 */
export function adminWithoutActiveCompany(platform: boolean, activeCompany: string | null): boolean {
  return platform && !activeCompany;
}

export const NO_ACCESS_MESSAGE = 'Kontot saknar åtkomst. Öppna din inbjudan eller kontakta din administratör.';
/**
 * The lockout counts a correct password as a success even without a company, so a removed person can still reach
 * their new invitation. Only the caller who proved the password learns that the account lacks access.
 */
export function loginOutcome(passwordOk: boolean, finishedOk: boolean, allowed: boolean): 'ok' | 'denied' | 'no_access' {
  if (!passwordOk || !finishedOk) return 'denied';
  return allowed ? 'ok' : 'no_access';
}

/** Supabase reports a failed or used email link with error/error_code in the query or the fragment. */
export function linkError(search: string, hash: string): boolean {
  const query = new URLSearchParams(search), fragment = new URLSearchParams(hash.replace(/^#/, ''));
  return [query, fragment].some(params => Boolean(params.get('error') || params.get('error_code')));
}

export const removalPreviewSchema = z.object({ companyId: z.string().uuid(), userId: z.string().uuid() });
export function parseRemovalPreview(input: unknown) { assertBoundedInput(input); return removalPreviewSchema.parse(input); }

export const inspectSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/i) });
export function parseInspect(input: unknown) { assertBoundedInput(input); return inspectSchema.parse(input); }

/**
 * After an invitation is accepted the new account's session is signed out. A session that has already ended (for
 * example by the password change just before) answers 401, 403 or 404: the account is signed out either way.
 */
export function sessionAlreadyEnded(error: { status?: number | undefined } | null | undefined): boolean {
  return !error || error.status === 401 || error.status === 403 || error.status === 404;
}
