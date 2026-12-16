import { lazy, Suspense } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { V2Scope, StatePage } from '@/components/estim/v2/scope';
import { PrototypePageShell } from '@/components/estim/prototype-page-shell';
import { useWorkspace } from '@/components/estim/workspace-context';

// Admin Support Mode: diagnostics for the company a platform admin has open, inside the customer's own page frame.
// Outside support mode there is nothing to show; every read is authorized again on the server.
const SupportTools = lazy(() => import('@/components/estim/support/support-pages').then(m => ({ default: m.SupportTools })));

export const Route = createFileRoute('/supportverktyg')({
  head: () => ({ meta: [{ title: 'estim · Supportläge' }, { name: 'robots', content: 'noindex' }] }),
  component: SupportToolsRoute,
});

function SupportToolsRoute() {
  const workspace = useWorkspace();
  if (!workspace.support) return <V2Scope standalone><StatePage card><div className="mt24"><h1>Supportläget är inte öppet</h1><p className="mt12">Öppna en kundvy från Administration.</p><p className="mt16"><Link to="/admin" className="v2-btn v2-btn-tonal">Till administrationen</Link></p></div></StatePage></V2Scope>;
  return <PrototypePageShell><V2Scope><Suspense fallback={null}><SupportTools /></Suspense></V2Scope></PrototypePageShell>;
}
