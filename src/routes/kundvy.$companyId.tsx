import { createFileRoute } from '@tanstack/react-router';
import { V2Scope } from '@/components/estim/v2/scope';
import { SupportWorkspace } from '@/components/estim/support/support-workspace';

// Admin Support Mode (flag SUPPORT_MODE): a platform admin's read-only view of one customer company. The company id
// lives only in the URL; every read is authorized again on the server (src/lib/support/support.functions.ts).
export const Route = createFileRoute('/kundvy/$companyId')({
  head: () => ({ meta: [{ title: 'estim · Supportläge' }, { name: 'robots', content: 'noindex' }] }),
  component: SupportRoute,
});

function SupportRoute() {
  const { companyId } = Route.useParams();
  // The key remounts the view, so switching company never shows the previous company's data.
  return <V2Scope standalone><SupportWorkspace key={companyId} companyId={companyId} /></V2Scope>;
}
