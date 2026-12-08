// Invitee names (server flag INVITEE_NAMES, off by default; docs/access/invitee-names.sql): the name typed when someone
// is invited, offered (editable) as the display name when the account is created. Browser-safe; no network.
import { z } from 'zod';

export const INVITEE_NAME_MAX = 100;
/** Optional name in an invitation form; blank means no name. */
export const inviteeNameField = z.string().trim().max(INVITEE_NAME_MAX);
export const ACCOUNT_NAME_MISSING = 'Fyll i ditt namn.';
/** Shown under every invitation name field: a blank name is fine, the person then types it when creating the account. */
export const INVITEE_NAME_HINT = 'Lämnas namnet tomt fyller personen i det själv.';
/** The owner's name is required in the admin wizard: employees' invitations name the owner, even before the owner has
 * created an account. */
export const OWNER_NAME_MISSING = 'Ange ägarens namn.';
export const OWNER_NAME_HINT = 'Står i inbjudan till medarbetarna och fylls i när ägaren skapar sitt konto.';

/** The name typed for the first owner in an onboarding team list, or null. */
export function firstOwnerName(team: unknown): string | null {
  if (!Array.isArray(team)) return null;
  const owner = (team as { role?: unknown; name?: unknown }[]).find(m => m && m.role === 'ägare');
  return owner ? cleanInviteeName(owner.name) : null;
}

/** A typed name as it is stored: control characters become spaces, blanks collapse, at most 100 characters; '' is none. */
export function cleanInviteeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const spaced = Array.from(value, ch => (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f ? ' ' : ch)).join('');
  const trimmed = spaced.replace(/\s+/g, ' ').trim();
  return trimmed ? Array.from(trimmed).slice(0, INVITEE_NAME_MAX).join('') : null;
}

/** A new account always gets a name: blank (or only spaces) is refused before anything is sent. */
export function accountNameError(name: string): string | null {
  return name.trim() ? null : ACCOUNT_NAME_MISSING;
}
