// Admin Support Mode in the customer's own workspace: mounted by the root layout around every page. Outside support
// mode it renders its children unchanged and loads nothing else; while a platform admin has a customer company open
// in this tab it loads the support provider, which feeds the pages that company's workspace (support-provider.tsx).
// Until the provider has loaded nothing is shown, so no page renders with the admin's own company in between.
import { lazy, Suspense, type ReactNode } from 'react';
import { useSupportCompany } from './use-support-company';

const SupportWorkspaceProvider = lazy(() => import('./support-provider').then(m => ({ default: m.SupportWorkspaceProvider })));

export function SupportBoundary({ children }: { children: ReactNode }) {
  const companyId = useSupportCompany();
  if (!companyId) return <>{children}</>;
  return <Suspense fallback={null}><SupportWorkspaceProvider key={companyId} companyId={companyId}>{children}</SupportWorkspaceProvider></Suspense>;
}
