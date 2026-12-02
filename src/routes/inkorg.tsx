import { createFileRoute } from '@tanstack/react-router';
import { InboxScreen } from '@/components/estim/inbox-screen';

export const Route = createFileRoute('/inkorg')({
  head: () => ({ meta: [
    { title: 'estim · Inkorg' },
    { name: 'description', content: 'Alla kunder, alla kanaler. AI:n svarar, du godkänner.' },
    { property: 'og:title', content: 'estim · Inkorg' },
    { property: 'og:description', content: 'Alla kunder, alla kanaler. AI:n svarar, du godkänner.' },
    { property: 'og:type', content: 'website' },
    { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: InboxScreen,
});
