import { createFileRoute } from '@tanstack/react-router';
import { ManagementPage } from '@/components/estim/management-page';

// `foretag` opens one company; `visa` opens the new-company form or the deletion settings instead.
export const Route = createFileRoute('/admin')({
  validateSearch: (search: Record<string, unknown>): { foretag?: string; visa?: 'nytt' | 'radering' } => ({
    ...(typeof search['foretag'] === 'string' ? { foretag: search['foretag'] } : {}),
    ...(search['visa'] === 'nytt' || search['visa'] === 'radering' ? { visa: search['visa'] } : {}),
  }),
  head: () => ({ meta: [{ title: 'estim · Administration' }, { name: 'description', content: 'Företag, team och inbjudningar i estim.' }, { property: 'og:title', content: 'estim · Administration' }, { property: 'og:description', content: 'Företag, team och inbjudningar i estim.' }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' }] }),
  component: () => <ManagementPage />,
});
