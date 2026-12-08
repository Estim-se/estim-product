// Invitee names (server flag INVITEE_NAMES, off by default; docs/access/invitee-names.sql): the name typed when someone
// is invited, offered (editable) as the display name when the account is created. Browser-safe; no network.
import { z } from 'zod';

export const INVITEE_NAME_MAX = 100;
/** Optional name in an invitation form; blank means no name. */
export const inviteeNameField = z.string().trim().max(INVITEE_NAME_MAX);
export const ACCOUNT_NAME_MISSING = 'Fyll i ditt namn.';
/** Shown under every invitation name field: a blank name is fine, the person then types it when creating the account. */
export const INVITEE_NAME_HINT = 'Lämnas namnet tomt fyller personen i det själv.';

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
