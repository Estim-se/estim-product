import { createFileRoute } from '@tanstack/react-router';
import { V2Scope } from '@/components/estim/v2/scope';
import { QuotePortalPage } from '@/components/estim/quote-portal-page';

export const Route = createFileRoute('/offert/$token')({
  head: () => ({
    meta: [
      { title: 'Offert' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  component: function OffertPortalRoute() {
    const { token } = Route.useParams();
    return (
      <V2Scope standalone>
        <QuotePortalPage token={token} />
      </V2Scope>
    );
  },
});
