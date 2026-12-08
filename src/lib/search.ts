// Pure search over the conversations already loaded for the signed-in company (menu search, flag VITE_NEW_UI).
// Reads existing state only: nothing is fetched, so company isolation is whatever the workspace load enforces.
import type { Thread } from '@/data/inbox';
import { customerKeyOf } from './inbox-layout';

export const SEARCH_GROUP_LIMIT = 6;
const SNIPPET_BEFORE = 24;
const SNIPPET_LENGTH = 90;

export type CustomerHit = { key: string; name: string; contact: string; threadId: string; conversations: number };
export type ConversationHit = { threadId: string; name: string; job: string; snippet: string };
export type QuoteHit = { threadId: string; nr: string; name: string; job: string };
export type SearchResult = { customers: CustomerHit[]; conversations: ConversationHit[]; quotes: QuoteHit[] };

/** Lower case without accents, so "bjork" finds "Björk". */
export const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const digits = (text: string) => text.replace(/\D/g, '');
const known = (value: string | undefined) => {
  const trimmed = value?.trim() ?? '';
  return trimmed && trimmed !== '—' ? trimmed : '';
};

function matcher(query: string) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return (...fields: string[]) => {
    const text = fold(fields.join(' \n '));
    const numbers = digits(text);
    // Every word must be found; a word of digits also matches a number written with spaces or dashes.
    // A leading 0 is dropped so "070…" finds "+46 70…".
    return words.every(w => {
      if (text.includes(w)) return true;
      const number = /^[\d+#-]+$/.test(w) ? digits(w).replace(/^0+/, '') : '';
      return number.length >= 3 && numbers.includes(number);
    });
  };
}

function snippet(text: string, query: string) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const first = fold(query).split(/\s+/).find(Boolean) ?? '';
  const at = Math.max(0, fold(flat).indexOf(first));
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const cut = flat.slice(start, start + SNIPPET_LENGTH);
  return `${start > 0 ? '…' : ''}${cut}${start + SNIPPET_LENGTH < flat.length ? '…' : ''}`;
}

/** Newest activity first when the time is known; otherwise the given order is kept. */
function newestFirst(threads: readonly Thread[]) {
  const at = (t: Thread) => (t.lastMessageAt ? Date.parse(t.lastMessageAt) || 0 : 0);
  return threads.map((t, i) => ({ t, i })).sort((a, b) => at(b.t) - at(a.t) || a.i - b.i).map(x => x.t);
}

/** Customers, conversations and quotes matching every word of the query. An empty query gives the latest conversations. */
export function searchWorkspace(threads: readonly Thread[], query: string, limit = SEARCH_GROUP_LIMIT): SearchResult {
  const ordered = newestFirst(threads);
  if (!query.trim()) {
    return { customers: [], quotes: [], conversations: ordered.slice(0, limit).map(t => ({ threadId: t.id, name: t.name, job: t.job, snippet: '' })) };
  }
  const matches = matcher(query);

  type CustomerGroup = {
    key: string;
    name: string;
    email: string;
    phone: string;
    threadId: string;
    conversations: number;
    fields: string[];
  };
  const groups = new Map<string, CustomerGroup>();
  for (const t of ordered) {
    const key = customerKeyOf(t);
    const email = known(t.email);
    const phone = known(t.phone);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        key,
        name: t.name,
        email,
        phone,
        threadId: t.id,
        conversations: 1,
        fields: [t.name, email, phone].filter(Boolean),
      });
      continue;
    }
    group.conversations += 1;
    if (!known(group.name) && known(t.name)) group.name = t.name;
    if (!group.email && email) group.email = email;
    if (!group.phone && phone) group.phone = phone;
    if (t.name) group.fields.push(t.name);
    if (email) group.fields.push(email);
    if (phone) group.fields.push(phone);
  }
  const customers: CustomerHit[] = [];
  for (const group of groups.values()) {
    if (customers.length >= limit) break;
    if (!matches(...group.fields)) continue;
    customers.push({
      key: group.key,
      name: group.name,
      contact: [group.email, group.phone].filter(Boolean).join(' · '),
      threadId: group.threadId,
      conversations: group.conversations,
    });
  }

  const conversations: ConversationHit[] = [];
  for (const t of ordered) {
    if (conversations.length >= limit) break;
    const message = [...t.msgs].reverse().find(m => matches(m.text));
    if (!message && !matches(t.name, t.job, known(t.place), known(t.addr))) continue;
    conversations.push({ threadId: t.id, name: t.name, job: t.job, snippet: message ? snippet(message.text, query) : '' });
  }

  const quotes: QuoteHit[] = [];
  for (const t of ordered) {
    if (quotes.length >= limit) break;
    if (!t.q || !matches(t.q.nr, `#${t.q.nr}`, t.name, t.job)) continue;
    quotes.push({ threadId: t.id, nr: t.q.nr, name: t.name, job: t.job });
  }

  return { customers, conversations, quotes };
}
