// Admin Support Mode (flag SUPPORT_MODE): whether Administration shows "Öppna kundvy" for one company. The server
// answers false without any read while the flag is off, and only for a platform admin and an active company where the
// flag is on; opening the view checks everything again and records the access.
// The server function is loaded only when asked, so Administration imports exactly what it did before; a failed
// question (or one that cannot load) hides the item.
import { useQuery } from '@tanstack/react-query';

export function useSupportEntry(companyId: string, active: boolean) {
  const query = useQuery({
    queryKey: ['support-available', companyId],
    queryFn: async () => {
      const { supportAvailability } = await import('@/lib/support/support.functions');
      return supportAvailability({ data: { companyIds: [companyId] } });
    },
    enabled: active,
    staleTime: 60_000,
    retry: false,
  });
  const available = active && query.data?.companyIds.includes(companyId) === true;
  return { available };
}
