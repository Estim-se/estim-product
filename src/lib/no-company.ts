// Page for a signed-in person who is not in any company (flag VITE_NO_COMPANY_PAGE, off by default).
// Browser-safe and presentation only: it never reads or changes company data.

type WorkspaceView = {
  mode: 'demo' | 'real';
  signedIn: boolean;
  loading: boolean;
  error: string;
  data: { company: unknown; platform: boolean } | null;
};

/**
 * Shown only in real mode, for a signed-in person whose workspace read succeeded without a company. Platform admins
 * keep their administration, and a failed or pending read keeps today's behaviour.
 */
export function showNoCompanyPage(flag: string | undefined, workspace: WorkspaceView): boolean {
  if (flag !== 'true' || workspace.mode !== 'real') return false;
  if (!workspace.signedIn || workspace.loading || workspace.error || !workspace.data) return false;
  return !workspace.data.company && !workspace.data.platform;
}

/** Up to two initials from the part of the address before @, for the account badge. */
export function accountInitials(email: string | null): string {
  const local = (email ?? '').split('@')[0] ?? '';
  const parts = local.split(/[._+-]+/).filter(Boolean);
  const letters = (parts.length > 1 ? parts.slice(0, 2).map(part => part[0]) : Array.from(local).slice(0, 2)).join('');
  return letters.toUpperCase() || '?';
}

export const STILL_NO_COMPANY = 'Kontot är fortfarande inte med i något företag. Har du fått en inbjudan öppnar du länken i mejlet först.';
export const RECHECK_FAILED = 'Kunde inte kontrollera kontot. Försök igen.';
