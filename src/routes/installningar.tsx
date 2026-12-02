import { createFileRoute } from '@tanstack/react-router';
import { V2Scope } from '@/components/estim/v2/scope';
import { SettingsPage } from '@/components/estim/settings-page';
import { PrototypePageShell } from '@/components/estim/prototype-page-shell';

// `del` names the open section (foretag, priser, ai, dokument, team, handelser) so other pages can link straight to it.
export const Route = createFileRoute('/installningar')({
  validateSearch: (search: Record<string, unknown>): { del?: string } => (typeof search['del'] === 'string' ? { del: search['del'] } : {}),
  head: () => ({ meta: [{ title: 'estim · Företaget' }, { name: 'description', content: 'Företagsuppgifter, priser, AI-inställningar, dokument och team.' }, { property: 'og:title', content: 'estim · Företaget' }, { property: 'og:description', content: 'Företagsuppgifter, priser, AI-inställningar, dokument och team.' }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' }] }),
  component: () => <PrototypePageShell><V2Scope><SettingsPage /></V2Scope></PrototypePageShell>,
});
