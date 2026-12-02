// Customer onboarding (ONBOARDING_V2 + VITE_NEW_UI): reads only the owner's own staged setup; members never call it.
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getOnboarding, getOnboardingFlag } from '@/lib/onboarding.functions';
import { useNewUi } from '@/lib/new-ui';
import { useWorkspace } from '../workspace-provider';

export const CUSTOMER_ONBOARDING_KEY = 'onboarding-customer';

export function useCustomerOnboarding() {
  const workspace = useWorkspace();
  const newUi = useNewUi();
  const owner = workspace.signedIn && workspace.mode === 'real' && workspace.data?.role === 'ägare';
  const flag = useServerFn(getOnboardingFlag), read = useServerFn(getOnboarding);
  const on = useQuery({ queryKey: ['onboarding-flag'], queryFn: () => flag(), enabled: newUi && owner, staleTime: 300_000, retry: false });
  const enabled = newUi && owner && on.data?.enabled === true;
  const company = workspace.data?.company?.id;
  const query = useQuery({ queryKey: [CUSTOMER_ONBOARDING_KEY, company], queryFn: () => read(), enabled, staleTime: 30_000, retry: false });
  return { enabled, onboarding: enabled ? query.data ?? null : null, loading: enabled && query.isPending, refetch: query.refetch };
}
