// The box under a sent quote message in Inbox. With the server flag SENT_QUOTE_VIEW (off by default) it shows the
// price and lines that message actually carried (its sent_quotes snapshot); otherwise, and whenever that cannot be
// read, it shows today's box, calculated from the conversation's latest quote version.
import { useContext, useRef, useState } from 'react';
import { QueryClientContext, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import type { Thread } from '@/data/inbox';
import { calc, kr } from '@/lib/quote';
import type { SentQuoteView } from '@/lib/sent-quote';
import { getSentQuoteForMessage } from '@/lib/sent-quote-view.functions';
import { Icon } from './icon';
import { canWithdrawSentQuote } from '@/lib/quote-withdraw';
import { SentQuotePdfButton } from './sent-quote-pdf-button';
import { WithdrawQuoteButton } from './withdraw-quote';
import { WorkspaceContext } from './workspace-context';
import { featurePartVisible } from '@/lib/feature-flag';

/** LOOK_FIXES part quote_card_width (plan item 10): the card takes the message's whole width. Read from the context
 * directly, so the box also renders where no workspace is provided. */
const useWide = () => (featurePartVisible(useContext(WorkspaceContext), 'LOOK_FIXES', 'quote_card_width') ? ' qcard-wide' : '');
import { Button } from '@/components/ui/button';

type Props = { messageId: string | undefined; thread: Thread; real: boolean };

/** Once the server has answered "flag off", no further message asks during this visit. */
const FLAG_OFF_KEY = ['sent-quote-view', 'flag-off'] as const;

export function SentQuoteBox(props: Props) {
  const hasClient = Boolean(useContext(QueryClientContext));
  if (!props.thread.q) return null;
  return props.real && props.messageId && hasClient ? (
    <SnapshotBox {...props} messageId={props.messageId} />
  ) : (
    <LatestQuoteBox {...props} />
  );
}

/**
 * "Öppna PDF" and, next to it, "Dra in offert" (server flag QUOTE_PORTAL): only on the card of the latest sent
 * version while it still waits for the customer's answer.
 */
function SentQuoteActions({ messageId, thread, pdf }: { messageId: string; thread: Thread; pdf: boolean }) {
  const workspace = useContext(WorkspaceContext);
  const sent = thread.sentQuote;
  const portal = workspace?.mode === 'real' && Boolean(workspace.data?.quotePortal);
  const show = portal && canWithdrawSentQuote(sent) && sent.messageId === messageId;
  const label = sent ? `${thread.q?.prisform !== 'fast' ? 'prisuppskattning' : 'offert'} #${sent.nr}` : 'offerten';
  return (
    <div className="sent-quote-actions">
      {pdf && <SentQuotePdfButton messageId={messageId} />}
      {portal && <WithdrawQuoteButton messageId={messageId} label={label} show={show} />}
    </div>
  );
}

/** Today's box: the conversation's latest quote version. */
function LatestQuoteBox({ messageId, thread: t, real }: Props) {
  const wide = useWide();
  if (!t.q) return null;
  const quoteCalc = calc(t.q);
  const isEstimate = t.q.prisform !== 'fast';
  return (
    <div className={`qcard${wide}`}>
      <div className="row between">
        <b>{isEstimate ? `Prisuppskattning #${t.q.nr}` : `Offert #${t.q.nr}`}</b>
        {!real && <span className="xs muted">länk · BankID</span>}
      </div>
      <div className="xs muted mt4">{t.job}</div>
      <div className="mt8 quote-amount">
        {kr(quoteCalc.betala)}{' '}
        <span className="xs muted">{quoteCalc.av > 0 ? 'efter ROT' : 'inkl. moms'}</span>
      </div>
      {real && messageId && <SentQuoteActions messageId={messageId} thread={t} pdf />}
    </div>
  );
}

function SnapshotBox(props: Props & { messageId: string }) {
  const { messageId } = props;
  const client = useQueryClient();
  const read = useServerFn(getSentQuoteForMessage);
  const flagOff =
    useQuery({ queryKey: FLAG_OFF_KEY, queryFn: () => false, enabled: false, staleTime: Infinity }).data === true;
  const sent = useQuery({
    queryKey: ['sent-quote-view', messageId],
    queryFn: async () => {
      const answer = await read({ data: { messageId } });
      if (!answer.enabled) client.setQueryData(FLAG_OFF_KEY, true);
      return answer;
    },
    enabled: !flagOff,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const view = !sent.isError && sent.data?.enabled ? sent.data.sent : null;
  return view ? <SentBox view={view} messageId={messageId} thread={props.thread} /> : <LatestQuoteBox {...props} />;
}

function SentBox({ view, messageId, thread }: { view: SentQuoteView; messageId: string; thread: Thread }) {
  const fallbackJob = thread.job;
  const [open, setOpen] = useState(false);
  const wide = useWide();
  const pointer = useRef<{ x: number; y: number; selection: string; dragged: boolean } | null>(null);
  return (
    <div
      className={`qcard cursor-pointer${wide}`}
      onPointerDown={(event) => {
        pointer.current = { x: event.clientX, y: event.clientY, selection: window.getSelection()?.toString() ?? '', dragged: false };
      }}
      onPointerMove={(event) => {
        const start = pointer.current;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) start.dragged = true;
      }}
      onPointerUp={() => {
        const start = pointer.current;
        const selection = window.getSelection()?.toString() ?? '';
        if (start && selection && selection !== start.selection) start.dragged = true;
      }}
      onDragStart={() => {
        if (pointer.current) pointer.current.dragged = true;
      }}
      onClick={(event) => {
        const dragged = pointer.current?.dragged;
        pointer.current = null;
        if (dragged) return;
        // Keep the PDF, withdrawal (including its portalled dialog) and chevron actions independent.
        if (!(event.target instanceof Element) || event.target.closest('.sent-quote-actions, button, a, [role="alertdialog"]')) return;
        setOpen((x) => !x);
      }}
    >
      <div className="row between">
        <b>{view.prisform !== 'fast' ? `Prisuppskattning #${view.nr}` : `Offert #${view.nr}`}</b>
      </div>
      <div className="xs muted mt4">{view.job || fallbackJob}</div>
      <div className="row between mt8">
        <div className="quote-amount">
          {kr(view.betala)} <span className="xs muted">{view.av > 0 ? 'efter ROT' : 'inkl. moms'}</span>
        </div>
        <Button
          variant="prototype"
          type="button"
          className="sent-quote-toggle"
          aria-expanded={open}
          aria-label={open ? 'Dölj skickade rader' : 'Visa skickade rader'}
          onClick={() => setOpen((x) => !x)}
        >
          <span className={`sent-quote-chev${open ? ' open' : ''}`} aria-hidden="true">
            <Icon name="chev" />
          </span>
        </Button>
      </div>
      {open && (
        // Same view as Versionshistorik in the quote panel, with the total the customer was sent.
        <div className="card mt8 mini-q sent-quote-lines">
          {view.lines
            .filter((l) => !l.opt || view.addOn)
            .map((l, i) => (
              <div key={i} className="r">
                <span>
                  {l.t} · {l.q} {l.u}
                </span>
                <span>{kr(l.q * l.p)}</span>
              </div>
            ))}
          <div className="r">
            <span>Kunden betalar</span>
            <span>{kr(view.betala)}</span>
          </div>
        </div>
      )}
      <SentQuoteActions messageId={messageId} thread={thread} pdf={view.hasPdf} />
    </div>
  );
}
