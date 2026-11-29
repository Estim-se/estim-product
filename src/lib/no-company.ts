// Pages for a signed-in person without an active company (flag VITE_NO_COMPANY_PAGE, off by default).
// Browser-safe and presentation only: nothing here reads or changes company data.

/** The build-time flag; Vite inlines it in both the browser and the server bundle. */
export function noCompanyPageEnabled(flag: string | undefined = import.meta.env['VITE_NO_COMPANY_PAGE']): boolean {
  return flag === 'true';
}

type WorkspaceView = {
  mode: 'demo' | 'real';
  signedIn: boolean;
  loading: boolean;
  error: string;
  data: { company: unknown; platform: boolean } | null;
};

/**
 * Whether the app asks the server why this person has no company: real mode, signed in, and either a read without a
 * company (not a platform admin) or a failed read, which is what a deactivated company gives. The server's answer
 * decides; a member whose read merely failed keeps today's error and retry.
 */
export function needsAccountCheck(flag: string | undefined, workspace: WorkspaceView): boolean {
  if (!noCompanyPageEnabled(flag) || workspace.mode !== 'real') return false;
  if (!workspace.signedIn || workspace.loading) return false;
  if (workspace.error) return true;
  return Boolean(workspace.data && !workspace.data.company && !workspace.data.platform);
}

/** What the server says about the signed-in account. */
export type AccountStatus =
  | { state: 'disabled' | 'member' | 'platform' | 'none' }
  | { state: 'inactive'; companyName: string | null };

/** Up to two initials from the part of the address before @, for the account badge. */
export function accountInitials(email: string | null): string {
  const local = (email ?? '').split('@')[0] ?? '';
  const parts = local.split(/[._+-]+/).filter(Boolean);
  const letters = (parts.length > 1 ? parts.slice(0, 2).map(part => part[0]) : Array.from(local).slice(0, 2)).join('');
  return letters.toUpperCase() || '?';
}

export const SUPPORT = { phone: '+46852514619', phoneLabel: '08-525 146 19', email: 'support@estim.se' } as const;
