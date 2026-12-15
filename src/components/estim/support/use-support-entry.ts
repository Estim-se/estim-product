// Admin Support Mode (flag SUPPORT_MODE): whether Administration shows "Öppna kundvy" for one company. The server
// answers false without any read while the flag is off, and only for a platform admin and an active company where the
// flag is on; opening the view checks everything again and records the access.
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { supportAvailability } from '@/lib/support/support.functions';

export function useSupportEntry(companyId: string, active: boolean) {
  const ask = useServerFn(supportAvailability);
  const query = useQuery({
    queryKey: ['support-available', companyId],
    queryFn: () => ask({ data: { companyIds: [companyId] } }),
    enabled: active,
    staleTime: 60_000,
    retry: false,
  });
  const available = active && query.data?.companyIds.includes(companyId) === true;
  return { available };
}
