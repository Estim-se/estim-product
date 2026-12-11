import { createFileRoute } from '@tanstack/react-router';
import { InboxScreen } from '@/components/estim/inbox-screen';
import { conversationIdFrom, useConversationLink } from '@/components/estim/conversation-link';

export const Route = createFileRoute('/inkorg')({
  // ?konversation=<id> (from the inbox notice mails) opens that conversation; anything else is dropped.
  validateSearch: (search: Record<string, unknown>): { konversation?: string; pris?: string } => {
    const id = conversationIdFrom(search['konversation']);
    return id ? { konversation: id, ...(search['pris'] === '1' ? { pris: '1' } : {}) } : {};
  },
  head: () => ({ meta: [
    { title: 'estim · Inkorg' },
    { name: 'description', content: 'Alla kunder, alla kanaler. AI:n svarar, du godkänner.' },
    { property: 'og:title', content: 'estim · Inkorg' },
    { property: 'og:description', content: 'Alla kunder, alla kanaler. AI:n svarar, du godkänner.' },
    { property: 'og:type', content: 'website' },
    { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: InboxRoute,
});

function InboxRoute() {
  const { konversation, pris } = Route.useSearch();
  const ready = useConversationLink(konversation, pris === '1');
  return ready ? <InboxScreen /> : <p role="status" className="muted" style={{ padding: 24 }}>Öppnar konversationen…</p>;
}
