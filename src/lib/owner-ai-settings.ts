// Owner-only AI settings (docs/channels/owner-only-ai-settings.md): browser-safe rules shared by the settings form,
// the Inbox switches and the server saves. Every member edits company details and prices; only an owner changes the
// document switches and automatic replies. The database triggers enforce the same rule.

import { AUTO_REPLY_TEXTS } from './channel-autoreply';

export const OWNER_ROLE = 'ägare';
/** companies.settings positions only an owner may change: [3] documents on WhatsApp, [7] documents on e-mail. */
export const OWNER_ONLY_SETTING_INDEXES = [3, 7] as const;
export const OWNER_ONLY_TEXT = 'Bara ägaren kan ändra AI-inställningarna.';

export const isOwnerRole = (role: unknown): boolean => role === OWNER_ROLE;

/**
 * What a non-owner's company save may write as `settings`: the submitted list with the owner-only positions taken
 * from the stored list, so the other positions are saved and a form opened before an owner changed a protected
 * switch never changes it back. A position the stored list does not have is left out, because adding it is a change.
 * null means the stored list cannot be kept as it is (missing or too short): leave `settings` out of the save.
 */
export function preserveOwnerOnlySettings(submitted: readonly unknown[], stored: unknown): unknown[] | null {
  if (!Array.isArray(stored)) return null;
  const next = [...submitted];
  for (const index of OWNER_ONLY_SETTING_INDEXES) {
    if (index < stored.length) {
      // Only ever one position short (the list is 7 or 8 long); a larger gap cannot be filled without inventing values.
      if (next.length < index) return null;
      next[index] = stored[index];
    } else if (next.length > index) {
      if (index !== next.length - 1) return null;
      next.length = index;
    }
  }
  return next;
}

/** The text a failed save shows when the reason is the owner rule; null for every other failure. */
export function ownerRuleMessage(cause: unknown): string | null {
  const text = cause instanceof Error ? cause.message : '';
  return text === AUTO_REPLY_TEXTS.askOwner || text === OWNER_ONLY_TEXT ? text : null;
}
