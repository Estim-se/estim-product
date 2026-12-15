// Admin Support Mode, phase 4: reads the "Kanaler" tab's data (SUPPORT_INTEGRATIONS) for the support view. Answers null
// while the flag is off for the company, so the tab stays hidden; any refusal of the support gate itself closes the
// whole view through onRefused. Cached only under 'support-integrations' with gcTime 0.
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { loadSupportIntegrations } from '@/lib/support/support.functions';
import { SUPPORT_REFRESH_MS, supportDenyCode } from '@/lib/support/support-rules';
import { supportIntegrationsKey, type SupportIntegrations } from '@/lib/support/support-integrations-rules';

/** Refusals that stay inside the tab; every other refusal closes the view. */
export const LOCAL_REFUSALS: ReadonlySet<string> = new Set(['integrations_off', 'wa_off', 'wa_failed', 'invalid']);

export function useSupportIntegrations(companyId: string, enabled: boolean, onRefused: (error: unknown) => void): { data: SupportIntegrations | null; failed: boolean } {
  const read = useServerFn(loadSupportIntegrations);
  const query = useQuery({
    queryKey: supportIntegrationsKey(companyId),
    queryFn: () => read({ data: { companyId } }),
    enabled,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: q => q.state.status === 'error' ? false : SUPPORT_REFRESH_MS,
  });
  const code = query.isError ? supportDenyCode(query.error) : null;
  useEffect(() => { if (query.isError && !LOCAL_REFUSALS.has(code ?? '')) onRefused(query.error); }, [query.isError, query.error, code, onRefused]);
  if (query.isError) return { data: null, failed: code !== 'integrations_off' };
  return { data: query.data ?? null, failed: false };
}
