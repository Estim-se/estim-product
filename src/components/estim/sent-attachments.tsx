// Attachments a person added to a sent reply (flag MANUAL_ATTACHMENTS), shown on that message so the conversation shows
// what the customer got. One query per conversation, shared by its messages; nothing renders while the flag is off.
import { useContext, useState } from 'react';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getSentAttachments, openSentAttachment } from '@/lib/draft-attachments.functions';
import type { SentAttachmentItem } from '@/lib/draft-attachments';
import { formatAttachmentSize } from '@/lib/mail-attachments';
import { Button } from '@/components/ui/button';
import { Icon } from './icon';

type Props = { threadId: string; messageId: string; sentAt?: string | undefined };
// A reply sent in the last two minutes may still be getting its attachments; look again shortly until then.
const RECENT_MS = 120_000;

export function SentAttachments(props: Props) {
  return useContext(QueryClientContext) ? <SentAttachmentsInner {...props} /> : null;
}

function SentAttachmentsInner({ threadId, messageId, sentAt }: Props) {
  const read = useServerFn(getSentAttachments);
  // Evaluated before every refetch, so the polling stops two minutes after sending even without a re-render.
  const recent = () => Boolean(sentAt) && Date.now() - Date.parse(sentAt!) < RECENT_MS;
  const status = useQuery({ queryKey: ['sent-attachments', threadId], queryFn: () => read({ data: { threadId } }),
    retry: false, staleTime: 60_000, refetchInterval: () => (recent() ? 10_000 : false) });
  if (!status.data?.enabled) return null;
  return <>{status.data.items.filter(i => i.messageId === messageId).map(item => <SentAttachment key={item.id} item={item} />)}</>;
}

function SentAttachment({ item }: { item: SentAttachmentItem }) {
  const open = useServerFn(openSentAttachment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const size = formatAttachmentSize(item.size ?? 0);
  async function show() {
    if (busy) return;
    setError('');
    const tab = window.open('', '_blank');
    if (!tab) { setError('Tillåt nya flikar för att öppna bilagan.'); return; }
    tab.opener = null;
    setBusy(true);
    try { tab.location.href = (await open({ data: { id: item.id } })).url; }
    catch (e) { tab.close(); setError(e instanceof Error ? e.message : 'Bilagan kunde inte öppnas.'); }
    finally { setBusy(false); }
  }
  return <>
    <Button variant="prototype" className="sent-document" disabled={busy} onClick={() => void show()} title={`Öppna ${item.name}`}>
      <span className="thumb"><Icon name={item.mime.startsWith('image/') ? 'foto' : 'doc'} /></span>
      <span>{item.name}{size && <span className="xs muted"> · {size}</span>}</span>
    </Button>
    {error && <p role="alert" className="xs muted mt4">{error}</p>}
  </>;
}
