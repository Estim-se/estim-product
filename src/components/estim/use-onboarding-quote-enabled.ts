import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getOnboardingFlag } from '@/lib/onboarding.functions';

export function useOnboardingQuoteEnabled() {
  const read = useServerFn(getOnboardingFlag);
  const query = useQuery({ queryKey: ['onboarding-flag'], queryFn: () => read(), retry: false, staleTime: 30_000 });
  return query.data?.quoteProfileEnabled === true;
}