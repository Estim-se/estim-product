import { useQuery } from '@tanstack/react-query';

/** Whether invitation forms show a name field (flag INVITEE_NAMES); off while loading and on any failure. The server
 * function is loaded on first use, so screens that never ask do not depend on it. */
export function useInviteeNames(): boolean {
  const on = useQuery({
    queryKey: ['invitee-names-flag'],
    queryFn: async () => (await import('@/lib/invitee-name.functions')).getInviteeNamesFlag(),
    staleTime: 300_000,
    retry: false,
  });
  return on.data?.enabled === true;
}
