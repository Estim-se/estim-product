import { useCallback, useContext, useEffect, useRef } from 'react';
import type { Thread } from '@/data/inbox';
import { Icon } from '../icon';
import { Message } from '../message';
import { useHistoryArrived, useLoadOlderOnScroll, useOlderMessagesStart, useShowAfter, useThreadHistory } from '../thread-history-hook';
import { WorkspaceContext } from '../workspace-context';

/** The conversation beside an open quote (Offerter): the messages only, read-only, newest at the bottom. Writing,
 * sending and moving messages stay in Inkorg. On narrow screens it covers the quote, with a fixed Till offerten button. */
export function QuoteConversation({ thread: t, onClose }: { thread: Thread; onClose: () => void }) {
  // Newest at the bottom: scroll only the panel's own list (scrollIntoView would also move the page behind).
  const list = useRef<HTMLDivElement>(null);
  const historyLoaded = useThreadHistory(t.id);
  // LAZY_INBOX: older messages are read when scrolled up to; reading them never jumps the panel to the bottom.
  const start = useOlderMessagesStart(t.id);
  const shown = start ? t.msgs.filter(m => (m.sentAt ?? '') >= start) : t.msgs;
  const workspace = useContext(WorkspaceContext);
  const loadingOlder = Boolean(workspace?.threadHistoryInfo?.(t.id).loadingOlder);
  const loadOlder = workspace?.loadOlderMessages;
  const showOlder = useCallback(async () => { if (start && loadOlder) await loadOlder(t.id); }, [start, loadOlder, t.id]);
  const conv = useRef<HTMLDivElement>(null);
  const olderSentinel = useLoadOlderOnScroll({ enabled: Boolean(start) && !loadingOlder, more: showOlder, list: conv, deps: shown.length });
  // A slow read (network) says so above the oldest shown message, where the messages will appear.
  const slowOpen = useShowAfter(!historyLoaded);
  const slowOlder = useShowAfter(loadingOlder);
  const last = t.msgs.at(-1)?.id ?? t.msgs.length;
  const toEnd = () => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; };
  useEffect(toEnd, [t.id, last]);
  // LAZY_INBOX: the newest messages can arrive after opening; the panel shows the end again then.
  useHistoryArrived(historyLoaded, toEnd);
  return <aside className="ui-v2 v2-quote-conv" aria-label={`Konversation med ${t.name}`}>
    <div className="v2-quote-conv-h">
      <div className="min-w-0"><div className="eyebrow">Konversation</div><h2 className="truncate">{t.name}</h2></div>
      <button type="button" className="v2-quote-conv-close" aria-label="Stäng konversationen" onClick={onClose}><Icon name="x" /></button>
    </div>
    <div ref={list} className="v2-quote-conv-b">
      {t.msgs.length === 0 ? <p className="v2-hem-muted">Inga meddelanden ännu.</p> :
        <section className="v2-ib-conv" aria-label="Meddelanden"><div ref={olderSentinel} aria-hidden="true" />{(slowOpen || slowOlder) && <p className="v2-ib-more" role="status">{slowOpen ? 'Hämtar meddelanden…' : 'Hämtar tidigare meddelanden…'}</p>}<div className="conv" ref={conv}>{shown.map((m, i) => <Message key={m.id ?? i} message={m} thread={t} readOnly />)}</div></section>}
    </div>
    {/* Shown only where the conversation covers the quote (narrow screens). */}
    <div className="v2-quote-conv-f"><button type="button" className="v2-quote-conv-back" onClick={onClose}><Icon name="offert" />Till offerten</button></div>
  </aside>;
}
