import { useEffect, useRef } from 'react';
import type { Thread } from '@/data/inbox';
import { Icon } from '../icon';
import { Message } from '../message';
import { useThreadHistory } from '../thread-history-hook';

/** The conversation beside an open quote (Offerter): the messages only, read-only, newest at the bottom. Writing,
 * sending and moving messages stay in Inkorg. On narrow screens it covers the quote, with a fixed Till offerten button. */
export function QuoteConversation({ thread: t, onClose }: { thread: Thread; onClose: () => void }) {
  // Newest at the bottom: scroll only the panel's own list (scrollIntoView would also move the page behind).
  const list = useRef<HTMLDivElement>(null);
  useThreadHistory(t.id);
  useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [t.id, t.msgs.length]);
  return <aside className="ui-v2 v2-quote-conv" aria-label={`Konversation med ${t.name}`}>
    <div className="v2-quote-conv-h">
      <div className="min-w-0"><div className="eyebrow">Konversation</div><h2 className="truncate">{t.name}</h2></div>
      <button type="button" className="v2-quote-conv-close" aria-label="Stäng konversationen" onClick={onClose}><Icon name="x" /></button>
    </div>
    <div ref={list} className="v2-quote-conv-b">
      {t.msgs.length === 0 ? <p className="v2-hem-muted">Inga meddelanden ännu.</p> :
        <section className="v2-ib-conv" aria-label="Meddelanden"><div className="conv">{t.msgs.map((m, i) => <Message key={m.id ?? i} message={m} thread={t} />)}</div></section>}
    </div>
    {/* Shown only where the conversation covers the quote (narrow screens). */}
    <div className="v2-quote-conv-f"><button type="button" className="v2-quote-conv-back" onClick={onClose}><Icon name="offert" />Till offerten</button></div>
  </aside>;
}
