// Opens the locked PDF snapshot for a sent quote message in Inbox (flag QUOTE_DELIVERY, off by default).
import { useContext, useState } from 'react';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getQuoteProfileSettings, openSentQuotePdf } from '@/lib/quote-settings.functions';
import { Button } from '@/components/ui/button';
import { Icon } from './icon';

export function SentQuotePdfButton({ messageId }: { messageId: string }) {
  return useContext(QueryClientContext) ? <SentQuotePdfButtonInner messageId={messageId} /> : null;
}

function SentQuotePdfButtonInner({ messageId }: { messageId: string }) {
  const check = useServerFn(getQuoteProfileSettings);
  const open = useServerFn(openSentQuotePdf);
  const flag = useQuery({
    queryKey: ['quote-delivery-flag'],
    queryFn: () => check(),
    retry: false,
    staleTime: 60_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!flag.data?.enabled) return null;

  async function handleOpen() {
    if (busy) return;
    setError('');
    const tab = window.open('', '_blank');
    if (!tab) {
      setError('Tillåt nya flikar för att öppna PDF:en.');
      return;
    }
    tab.opener = null;
    setBusy(true);
    try {
      const res = await open({ data: { messageId } });
      if (!res.url) {
        tab.close();
        setError('Ingen sparad offert-PDF för detta meddelande.');
        return;
      }
      tab.location.href = res.url;
    } catch (e) {
      tab.close();
      setError(e instanceof Error ? e.message : 'PDF:en kunde inte öppnas.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt8">
      <Button variant="prototype" className="btn btn-ghost btn-xs" disabled={busy} onClick={() => void handleOpen()}>
        <Icon name="doc" />
        {busy ? 'Öppnar…' : 'Öppna PDF'}
      </Button>
      {error && <div className="xs muted mt4" role="status">{error}</div>}
    </div>
  );
}
