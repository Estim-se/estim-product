import { useMemo, useState, type CSSProperties } from 'react';
import { useNavigate } from '@tanstack/react-router';
import demo from '@/data/demo.json';
import { channelIcon } from '@/data/inbox';
import { formatFullSwedishDateTime } from '@/lib/format-time';
import { calc, kr } from '@/lib/quote';
import { quoteUiStatus } from '@/lib/ui-status';
import { canWithdrawSentQuote } from '@/lib/quote-withdraw';
import { QUOTE_TABS, QUOTE_TABS_WITH_CLOSED, declinedLabel, filterQuotes, quoteMetaFromData, quoteRows, quoteSummary, quoteTab, sentLabel, tabCounts, withdrawnLabel, type QuoteTab } from '@/lib/quotes-overview';
import { Icon } from '../icon';
import { useEstim } from '../store-provider';
import { useWorkspace } from '../workspace-provider';
import { NewRequest } from '../new-request';
import { WithdrawQuoteButton } from '../withdraw-quote';
import { Btn, Card, EmptyState, Page, Pill, StatStrip } from './index';

const channelName = (ch: string) => (demo.channels as Record<string, string[]>)[ch]?.[0] ?? ch;
const offers = (n: number) => `${n} ${n === 1 ? 'offert' : 'offerter'}`;

/** Offerter (new look): key figures, tabs and one row per quote. A click on a row opens the quote. */
export function OfferterV2() {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  const real = workspace.mode === 'real';
  const navigate = useNavigate();
  // Server flag QUOTE_PORTAL: without it there is no Avslutade tab and no declined figure.
  const portal = real && Boolean(workspace.data?.quotePortal);
  const tabs = portal ? QUOTE_TABS_WITH_CLOSED : QUOTE_TABS;
  const [tab, setTab] = useState<QuoteTab>('utkast');
  const [newRequest, setNewRequest] = useState(false);
  const meta = useMemo(() => (real ? quoteMetaFromData(workspace.data) : new Map()), [real, workspace.data]);
  const summary = quoteSummary(state.threads, meta);
  const counts = tabCounts(state.threads);
  const list = filterQuotes(state.threads, tab);
  const rows = quoteRows(list, state.threads);
  const draftTotal = filterQuotes(state.threads, 'utkast').reduce((sum, t) => sum + calc(t.q).betala, 0);

  const toInbox = (id: string) => { actions.select(id); void navigate({ to: '/inkorg' }); };
  const newQuote = () => { if (real) setNewRequest(true); else { actions.simNew(); void navigate({ to: '/inkorg' }); } };

  return <Page title="Offerter" subtitle="Utkasten är förberedda av estim utifrån era priser. Granska, justera och skicka."
    actions={<Btn variant="primary" className="v2-new-quote" icon="plus" onClick={newQuote}>Ny offert</Btn>}>
    <StatStrip label="Offerter i siffror" items={[
      { label: 'Utkast att granska', value: kr(draftTotal), sub: offers(counts.utkast) },
      { label: 'Skickade, väntar på svar', value: kr(summary.openTotal), sub: offers(summary.openCount) },
      { label: `Vunnet i ${summary.month}`, value: kr(summary.wonTotal), sub: offers(summary.wonCount) },
      ...(portal ? [{ label: 'Avböjda', value: String(summary.declinedCount), sub: summary.declinedCount === 1 ? 'offert' : 'offerter' }] : []),
    ]} />
    <div className="v2-quote-toolbar">
      <div className="v2-tabs" role="tablist" aria-label="Visa offerter">
        {tabs.map(t => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="v2-tab" onClick={() => setTab(t.id)}>
          {t.label}<span> {counts[t.id]}</span>
        </button>)}
      </div>
    </div>
    {list.length === 0 ? <Card><EmptyState title="Inga offerter här" text="Offerter skapas från förfrågningar i Inkorgen." /></Card> :
      <div className="v2-quote-table" role="table" aria-label="Offerter">
        <div className="v2-quote-row v2-quote-headrow" role="row">
          {['Nr', 'Offert', 'Kund', 'Kanal', 'Status', 'Senast'].map(h => <span key={h} role="columnheader">{h}</span>)}
          <span role="columnheader" className="v2-quote-num">Belopp</span>
          <span role="columnheader"><span className="sr-only">Åtgärder</span></span>
        </div>
        {rows.map(({ thread: t, depth, addOnLabel, totals }) => {
          const status = quoteUiStatus(t, t.sentQuote?.decision);
          const group = quoteTab(t);
          const sent = group !== 'utkast';
          const closed = group === 'avslutade';
          const withdrawn = closed && t.sentQuote?.decision === 'withdrawn';
          const reason = closed && !withdrawn ? t.sentQuote?.reason : null;
          // "Dra in offert" (QUOTE_PORTAL): the latest sent version, while it still waits for the customer's answer.
          const sentMessageId = portal && group === 'skickade' ? t.sentQuote?.messageId : undefined;
          const rowStyle = depth > 0 ? ({ '--quote-depth': Math.min(depth, 3) } as CSSProperties) : undefined;
          return <article key={t.id} role="row" className={`v2-quote-row${depth > 0 ? ' v2-quote-addon' : ''}`} data-depth={depth > 0 ? depth : undefined} style={rowStyle} data-testid="quote-card" onClick={() => actions.openDrawer(t.id)}>
            <span role="cell" className="v2-quote-nr">#{t.q.nr}</span>
            <span role="cell" className="v2-quote-what">
              <h3 className="v2-quote-job">{t.job}</h3>
              {addOnLabel && <span className="v2-quote-addon-label">{addOnLabel}</span>}
              <span className="v2-quote-who">{t.place || '–'}</span>
            </span>
            <span role="cell" className="v2-quote-customer">{t.name}</span>
            <span role="cell" className="v2-quote-ch"><Icon name={channelIcon(t.ch)} />{channelName(t.ch)}</span>
            <span role="cell" className="v2-quote-status"><Pill tone={status.tone}>{status.label}</Pill></span>
            <span role="cell" className="v2-quote-when">{closed ? <>{withdrawn ? withdrawnLabel(t.sentQuote?.decidedAt) : declinedLabel(t.sentQuote?.decidedAt)}{reason && <span className="v2-quote-reason" title={reason}>{reason}</span>}</> : sent ? sentLabel(t, meta.get(t.id)) : t.lastMessageAt ? <time dateTime={t.lastMessageAt} title={formatFullSwedishDateTime(t.lastMessageAt)}>{t.time}</time> : t.time}</span>
            <span role="cell" className="v2-quote-total v2-quote-num">
              {kr(totals ? totals.own : calc(t.q).betala)}
              {totals && totals.withAddOns !== totals.own && <span className="v2-quote-total-sub">Totalt med tillägg: {kr(totals.withAddOns)}</span>}
            </span>
            <span role="cell" className="v2-quote-actions" onClick={e => e.stopPropagation()}>
              {sentMessageId && <WithdrawQuoteButton v2 messageId={sentMessageId} show={canWithdrawSentQuote(t.sentQuote)} label={`${t.q.prisform !== 'fast' ? 'prisuppskattning' : 'offert'} #${t.sentQuote?.nr ?? t.q.nr}`} />}
              {(group === 'skickade' || closed) && <Btn variant="tonal" onClick={() => toInbox(t.id)}>Följ upp</Btn>}
              <Btn variant="link" icon="inbox" aria-label="Inkorgen" title="Visa i Inkorgen" onClick={() => toInbox(t.id)} />
              <Btn variant="link" icon="chev" aria-label="Öppna" title="Öppna offerten" onClick={() => actions.openDrawer(t.id)} />
            </span>
          </article>;
        })}
      </div>}
    {real && newRequest && <NewRequest onClose={() => setNewRequest(false)} />}
  </Page>;
}
