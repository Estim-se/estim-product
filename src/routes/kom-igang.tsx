import { createFileRoute } from '@tanstack/react-router';
import { PrototypePageShell } from '@/components/estim/prototype-page-shell';
import { CustomerOnboardingPage } from '@/components/estim/v2/customer-onboarding';

// Owner onboarding (ONBOARDING_V2 + VITE_NEW_UI); the page itself shows nothing to anyone else.
// ?steg=channels opens the wizard on Kanaler: /epost-klar sends the owner back here after the mailbox login.
export const Route = createFileRoute('/kom-igang')({
  validateSearch: (search: Record<string, unknown>): { steg?: 'channels' } => (search['steg'] === 'channels' ? { steg: 'channels' } : {}),
  head: () => ({ meta: [{ title: 'estim · Kom igång' }, { name: 'description', content: 'Gå igenom det estim har förberett och godkänn.' }, { property: 'og:title', content: 'estim · Kom igång' }, { property: 'og:description', content: 'Gå igenom det estim har förberett och godkänn.' }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' }] }),
  component: KomIgang,
});

function KomIgang() {
  const { steg } = Route.useSearch();
  return <PrototypePageShell><CustomerOnboardingPage {...(steg ? { startStep: steg } : {})} /></PrototypePageShell>;
}
