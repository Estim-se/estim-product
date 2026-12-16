import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { V2Scope, StatePage, Loading } from '@/components/estim/v2/scope';
import { startSupport, supportCompany } from '@/lib/support/support-session';

// Admin Support Mode (flag SUPPORT_MODE): the entry from Administration → "Öppna kundvy". It opens the company in this
// tab and goes to the customer's own start page, where the customer's pages show that company through the support
// gateway (src/components/estim/support/support-provider.tsx). The id only names the company: every read and save is
// authorized again on the server (src/lib/support/support.functions.ts), so a company the admin may not open shows
// "Kundvyn är stängd" and no data.
export const Route = createFileRoute('/kundvy/$companyId')({
  head: () => ({ meta: [{ title: 'estim · Supportläge' }, { name: 'robots', content: 'noindex' }] }),
  component: SupportEntry,
});

function SupportEntry() {
  const { companyId } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useEffect(() => {
    // Every cached answer so far belongs to the admin's own company: dropped before any customer page can show it.
    queryClient.clear();
    startSupport(companyId);
    if (supportCompany() === companyId.toLowerCase()) void navigate({ to: '/', replace: true });
    else void navigate({ to: '/admin', replace: true });
  }, [companyId, navigate, queryClient]);
  return <V2Scope standalone><StatePage><Loading label="Öppnar kundvyn…" shape="page" className="mt24" /></StatePage></V2Scope>;
}
