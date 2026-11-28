/**
 * supabase-js re-emits SIGNED_IN for the already signed-in user whenever the tab regains focus (session recovery).
 * Only a SIGNED_IN for a different (or first) user is a real sign-in that needs a fresh workspace and caches.
 */
export function isSessionRecovery(event: string, eventUserId: string | undefined, loadedUserId: string | null) {
  return event === 'SIGNED_IN' && Boolean(eventUserId) && eventUserId === loadedUserId;
}

/**
 * A workspace read for the signed-in user that has no company, after an earlier read for the same user had one, means
 * the person was removed from the company. Platform admins keep their session, and a read that started for another
 * user (an account switch during the read) is ignored. Returns whether to sign out and the user whose company is known.
 */
export function companyRemoval(
  readUser: string | null,
  currentUser: string | null,
  companyUser: string | null,
  hasCompany: boolean,
  platform: boolean,
): { removed: boolean; companyUser: string | null } {
  if (!readUser || readUser !== currentUser) return { removed: false, companyUser };
  if (hasCompany) return { removed: false, companyUser: readUser };
  if (companyUser !== readUser) return { removed: false, companyUser };
  return { removed: !platform, companyUser: null };
}
