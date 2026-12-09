// "Dra in offert" (server flag QUOTE_PORTAL): asks first, withdraws the sent quote a message carried, reads the
// workspace again and words the answer. Used by the sent quote card in Inkorgen and the rows in Offerter (new look).
import { useCallback, useContext, useState, type ReactNode } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { withdrawMessage, type WithdrawResult } from '@/lib/quote-withdraw';
import { withdrawSentQuote } from '@/lib/quote-withdraw.functions';
import { ConfirmDialog } from './confirm-dialog';
import { Btn } from './v2/controls';
import { WorkspaceContext } from './workspace-context';

type Target = { messageId: string; label: string };

/** `ask` opens the confirmation; `dialog` must be rendered once; `message` is the line to show after an attempt. */
function useWithdrawQuote(): { ask: (target: Target) => void; busy: boolean; message: string; dialog: ReactNode } {
  const withdraw = useServerFn(withdrawSentQuote);
  const workspace = useContext(WorkspaceContext);
  const [target, setTarget] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const run = useCallback(
    async (messageId: string) => {
      if (busy) return;
      setBusy(true);
      setMessage('');
      let result: WithdrawResult;
      try {
        result = await withdraw({ data: { messageId } });
      } catch {
        result = { ok: false, reason: 'failed' };
      }
      setMessage(withdrawMessage(result));
      setBusy(false);
      // Also after a refusal: the quote may have been answered, replaced or withdrawn by someone else meanwhile.
      if (result.ok || (result.reason !== 'busy' && result.reason !== 'failed' && result.reason !== 'disabled')) {
        try {
          await workspace?.refresh();
        } catch {
          // The next ordinary refresh shows the change.
        }
      }
    },
    [busy, withdraw, workspace],
  );

  const dialog = (
    <ConfirmDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) setTarget(null);
      }}
      title={`Dra in ${target?.label ?? 'offerten'}?`}
      description="Kunden kan inte längre godkänna eller avböja den. Kunden får inget meddelande om att den dragits in. Det går inte att ångra, men du kan skicka en ny version."
      confirmLabel="Dra in offert"
      onConfirm={() => {
        if (target) void run(target.messageId);
      }}
    />
  );
  return { ask: setTarget, busy, message, dialog };
}

/**
 * The button with its confirmation and result line: on the sent quote card in Inkorgen, and with `v2` on a row in
 * Offerter (new look). `show` false keeps only the result line, so an answer stays readable after the list updates.
 */
export function WithdrawQuoteButton({ messageId, label, show, v2 = false }: { messageId: string; label: string; show: boolean; v2?: boolean }) {
  const { ask, busy, message, dialog } = useWithdrawQuote();
  if (!show && !message) return null;
  const text = busy ? 'Drar in…' : 'Dra in offert';
  if (v2) {
    return (
      <>
        {message && <span className="v2-quote-notice" role="status">{message}</span>}
        {show && <Btn variant="link" disabled={busy} onClick={() => ask({ messageId, label })}>{text}</Btn>}
        {dialog}
      </>
    );
  }
  return (
    <div className="mt8">
      {show && (
        <Button variant="prototype" className="btn btn-ghost btn-xs" disabled={busy} onClick={() => ask({ messageId, label })}>
          {text}
        </Button>
      )}
      {message && <div className="xs muted mt4" role="status">{message}</div>}
      {dialog}
    </div>
  );
}
