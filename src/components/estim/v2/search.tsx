import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import type { Thread } from '@/data/inbox';
import { calc, kr } from '@/lib/quote';
import { searchWorkspace } from '@/lib/search';
import { Icon } from '../icon';
import { useEstim } from '../store-provider';
import { markOpenFromHem } from './open-from-hem';

/** Opens and closes the search with ⌘K / Ctrl+K. */
export function useSearchShortcut(toggle: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);
}

/** Search (new look): finds customers, conversations and quotes in what is already loaded; it only opens things. */
export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { state, actions } = useEstim();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  // Tolerates a store without state (shell tests).
  const threads: Thread[] = state?.threads ?? [];
  const result = useMemo(() => (open ? searchWorkspace(threads, query) : null), [open, threads, query]);
  const byId = useMemo(() => new Map(threads.map(t => [t.id, t])), [threads]);

  const change = (next: boolean) => { if (!next) setQuery(''); onOpenChange(next); };
  // The same hand-off as Hem: the inbox opens the selected conversation, full screen on mobile.
  const openThread = (id: string) => { change(false); actions.select(id); markOpenFromHem(); void navigate({ to: '/inkorg' }); };
  const openQuote = (id: string) => { change(false); actions.openDrawer(id); };

  const empty = result && !result.customers.length && !result.conversations.length && !result.quotes.length;
  return <Dialog.Root open={open} onOpenChange={change}>
    <Dialog.Portal>
      <Dialog.Overlay className="ui-v2 v2-sheet-overlay" />
      <Dialog.Content className="ui-v2 v2-search" aria-describedby={undefined}>
        <Dialog.Title className="sr-only">Sök</Dialog.Title>
        <Command shouldFilter={false} label="Sök">
          <div className="v2-search-field">
            <Icon name="search" />
            <Command.Input value={query} onValueChange={setQuery} placeholder="Sök kund, konversation eller offert" autoFocus />
            <Dialog.Close className="v2-search-close" aria-label="Stäng">Esc</Dialog.Close>
          </div>
          <Command.List className="v2-search-list">
            {empty && <p className="v2-search-empty" role="status">{query.trim() ? `Inga träffar på "${query.trim()}".` : 'Det finns inget att söka i ännu.'}</p>}
            {result && result.customers.length > 0 && <Command.Group heading="Kunder">
              {result.customers.map(c => <Command.Item key={c.key} value={`kund:${c.key}`} onSelect={() => openThread(c.threadId)}>
                <Icon name="user" />
                <span className="v2-search-main"><b>{c.name}</b>{c.contact && <span>{c.contact}</span>}</span>
                <span className="v2-search-side">{c.conversations} {c.conversations === 1 ? 'konversation' : 'konversationer'}</span>
              </Command.Item>)}
            </Command.Group>}
            {result && result.conversations.length > 0 && <Command.Group heading={query.trim() ? 'Konversationer' : 'Senaste konversationer'}>
              {result.conversations.map(c => <Command.Item key={c.threadId} value={`konversation:${c.threadId}`} onSelect={() => openThread(c.threadId)}>
                <Icon name="inbox" />
                <span className="v2-search-main"><b>{c.job || c.name}</b><span>{c.snippet || c.name}</span></span>
                <span className="v2-search-side">{byId.get(c.threadId)?.time}</span>
              </Command.Item>)}
            </Command.Group>}
            {result && result.quotes.length > 0 && <Command.Group heading="Offerter">
              {result.quotes.map(q => {
                const quote = byId.get(q.threadId)?.q;
                return <Command.Item key={q.threadId} value={`offert:${q.threadId}`} onSelect={() => openQuote(q.threadId)}>
                  <Icon name="offert" />
                  <span className="v2-search-main"><b>#{q.nr} · {q.job || q.name}</b><span>{q.name}</span></span>
                  {quote && <span className="v2-search-side">{kr(calc(quote).betala)}</span>}
                </Command.Item>;
              })}
            </Command.Group>}
          </Command.List>
        </Command>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
