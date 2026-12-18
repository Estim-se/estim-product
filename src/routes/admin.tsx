import { createFileRoute } from '@tanstack/react-router';
import { V2Scope } from '@/components/estim/v2/scope';
import { ManagementPage } from '@/components/estim/management-page';

const ADMIN_VIEWS = ['nytt', 'radering', 'testforetag', 'tester'] as const;
type AdminView = typeof ADMIN_VIEWS[number];

// `foretag` opens one company; `visa` opens the new-company form, the deletion settings, the new-test-company form or
// the page "Tester" (the last two only while TEST_COMPANY is on) instead.
export const Route = createFileRoute('/admin')({
  validateSearch: (search: Record<string, unknown>): { foretag?: string; visa?: AdminView; testkanal?: string } => ({
    ...(typeof search['testkanal'] === 'string' ? { testkanal: search['testkanal'] } : {}),
    ...(typeof search['foretag'] === 'string' ? { foretag: search['foretag'] } : {}),
    ...(ADMIN_VIEWS.includes(search['visa'] as AdminView) ? { visa: search['visa'] as AdminView } : {}),
  }),
  head: () => ({ meta: [{ title: 'estim · Administration' }, { name: 'description', content: 'Företag, team och inbjudningar i estim.' }, { property: 'og:title', content: 'estim · Administration' }, { property: 'og:description', content: 'Företag, team och inbjudningar i estim.' }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' }] }),
  component: () => <V2Scope standalone><ManagementPage /></V2Scope>,
});
