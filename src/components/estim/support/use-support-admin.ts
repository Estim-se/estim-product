// Admin Support Mode, phase 3 (flag SUPPORT_ADMIN): the editors' data in the customer view (support-admin.tsx).
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { loadSupportAdmin } from '@/lib/support/support.functions';
import { supportAdminKey, type SupportAdminData } from '@/lib/support/support-admin-rules';
import { SUPPORT_REFRESH_MS, supportDenyCode } from '@/lib/support/support-rules';

export type SupportAdminView = SupportAdminData & { ready: boolean };

/**
 * The editors' data, read only after the view has opened. Null while SUPPORT_ADMIN is off for the company (the view
 * stays read-only); any other refusal is passed on, so the view closes as for its own reads.
 */
export function useSupportAdmin(companyId: string, enabled: boolean, onRefused: (error: unknown) => void): SupportAdminView | null {
  const read = useServerFn(loadSupportAdmin);
  const query = useQuery({
    queryKey: supportAdminKey(companyId),
    queryFn: () => read({ data: { companyId } }),
    enabled,
    gcTime: 0,
    retry: false,
    refetchInterval: q => q.state.error ? false : SUPPORT_REFRESH_MS,
  });
  // Any refusal other than "changes are off" closes the view like a refusal of its own reads.
  useEffect(() => {
    if (query.isError && supportDenyCode(query.error) !== 'admin_off') onRefused(query.error);
  }, [query.isError, query.error, onRefused]);
  return query.isError ? null : query.data ?? null;
}

