import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { PrototypePageShell } from '@/components/estim/prototype-page-shell';
import { TendersPage } from '@/components/estim/tenders-page';
import { TendersPageV2 } from '@/components/estim/v2/tenders-v2';
import { useNewUi } from '@/lib/new-ui';

export const Route = createFileRoute('/anbud')({
  validateSearch: (search: Record<string, unknown>): { anbud?: string; steg?: number } => {
    const steg = Number(search['steg']);
    return {
      ...(typeof search['anbud'] === 'string' && search['anbud'] ? { anbud: search['anbud'] } : {}),
      ...(Number.isInteger(steg) && steg >= 1 && steg <= 5 ? { steg } : {}),
    };
  },
  head: () => ({ meta: [
    { title: 'estim · Anbud' },
    { name: 'description', content: 'Anbud och företagets privata anbudsunderlag.' },
    { property: 'og:title', content: 'estim · Anbud' },
    { property: 'og:description', content: 'Anbud och företagets privata anbudsunderlag.' },
    { property: 'og:type', content: 'website' },
    { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: AnbudRoute,
});

function AnbudRoute() {
  const newUi = useNewUi();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: '/anbud' });
  return <PrototypePageShell>{newUi
    ? <TendersPageV2 {...search} onNavigate={s => void navigate({ search: s })} />
    : <TendersPage />}</PrototypePageShell>;
}
