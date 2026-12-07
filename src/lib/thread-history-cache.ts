// LAZY_INBOX: the opened conversations' histories, page by page. A conversation opens with its newest messages; older
// pages are added when the view scrolls up to them. A history read after the workspace last changed is reused when the
// conversation is opened again; after a change, only the open conversations' newest pages are read again. A failed
// read is tried again after a pause while the conversation is open. Pure state with injected readers, so it is tested
// without React or a network.
import type { ThreadHistory } from './thread-history';

type Message = ThreadHistory['messages'][number];
export interface Cursor { sentAt: string; createdAt: string; id: string }
export interface HistoryReaders {
  readNewest: (threadId: string) => Promise<ThreadHistory & { hasOlder: boolean }>;
  readOlder: (threadId: string, before: Cursor) => Promise<{ messages: ThreadHistory['messages']; hasOlder: boolean }>;
}
export interface HistoryInfo {
  /** The newest page has been read at least once. */
  loaded: boolean;
  /** Older messages exist in the database that are not read yet. */
  hasOlder: boolean;
  /** The oldest read message, where the shown conversation starts while older ones exist. */
  oldest: Cursor | null;
  loadingOlder: boolean;
}

interface Entry extends ThreadHistory { hasOlder: boolean; stamp: string }

const order = (a: Message, b: Message) =>
  a.sent_at < b.sent_at ? -1 : a.sent_at > b.sent_at ? 1 : a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function mergeMessages(older: readonly Message[], newer: readonly Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (const m of older) byId.set(m.id, m);
  for (const m of newer) byId.set(m.id, m);
  return [...byId.values()].sort(order);
}

const NOT_LOADED: HistoryInfo = { loaded: false, hasOlder: false, oldest: null, loadingOlder: false };

/** How long a failed read waits before it is tried again. */
export const RETRY_MS = 3000;

export function createThreadHistoryCache(readers: HistoryReaders, onChange: () => void, retryMs = RETRY_MS) {
  const entries = new Map<string, Entry>();
  const open = new Map<string, number>();
  const readingNewest = new Set<string>();
  const readingOlder = new Set<string>();
  // After a failed older-page read, the view asks again as soon as the read ends; that is refused until this time.
  const olderNotBefore = new Map<string, number>();
  const retries = new Set<ReturnType<typeof setTimeout>>();
  let generation = 0;

  // Runs the read again after the pause, unless the conversation is closed or everything is cleared before.
  function retryLater(gen: number, threadId: string, read: () => void) {
    const timer = setTimeout(() => {
      retries.delete(timer);
      if (gen === generation && open.has(threadId)) read();
    }, retryMs);
    retries.add(timer);
  }

  function readNewest(threadId: string, stamp: string) {
    if (readingNewest.has(threadId)) return;
    const gen = generation;
    readingNewest.add(threadId);
    void readers.readNewest(threadId)
      .then(page => {
        if (gen !== generation) return;
        const before = entries.get(threadId);
        // The older pages read earlier stay. A message in the newest page's range that the page no longer returns left
        // the conversation for another one, so it goes; messages both have take the newer copy.
        const first = page.messages[0];
        entries.set(threadId, {
          messages: mergeMessages(first ? (before?.messages ?? []).filter(m => order(m, first) < 0) : [], page.messages),
          quotes: page.quotes,
          audit: page.audit,
          hasOlder: before && before.messages.length > page.messages.length ? before.hasOlder && page.hasOlder : page.hasOlder,
          stamp,
        });
        onChange();
      })
      .catch(() => {
        // The conversation keeps what it has and, while it is open, reads again shortly; a closed one when opened.
        retryLater(gen, threadId, () => readNewest(threadId, stamp));
      })
      .finally(() => { if (gen === generation) readingNewest.delete(threadId); });
  }

  async function loadOlder(threadId: string): Promise<void> {
    const entry = entries.get(threadId);
    const first = entry?.messages[0];
    if (!entry || !entry.hasOlder || !first || readingOlder.has(threadId)) return;
    if (Date.now() < (olderNotBefore.get(threadId) ?? 0)) return;
    const gen = generation;
    readingOlder.add(threadId);
    onChange();
    try {
      const page = await readers.readOlder(threadId, { sentAt: first.sent_at, createdAt: first.created_at, id: first.id });
      const now = entries.get(threadId);
      if (gen !== generation || !now) return;
      entries.set(threadId, { ...now, messages: mergeMessages(page.messages, now.messages), hasOlder: page.hasOlder });
    } catch {
      // Nothing arrived: the page is read once more after the pause, and scrolling up again tries too.
      olderNotBefore.set(threadId, Date.now() + retryMs);
      retryLater(gen, threadId, () => { olderNotBefore.delete(threadId); void loadOlder(threadId); });
    } finally {
      if (gen === generation) readingOlder.delete(threadId);
      onChange();
    }
  }

  return {
    /** The read histories, for mergeThreadHistory. */
    histories(): ReadonlyMap<string, ThreadHistory> { return entries; },

    /** A view shows the conversation; reads its newest page unless one read since the last change is kept. */
    open(threadId: string, stamp: string): () => void {
      open.set(threadId, (open.get(threadId) ?? 0) + 1);
      olderNotBefore.delete(threadId);
      if (entries.get(threadId)?.stamp !== stamp) readNewest(threadId, stamp);
      return () => {
        const left = (open.get(threadId) ?? 1) - 1;
        if (left > 0) open.set(threadId, left); else open.delete(threadId);
      };
    },

    /** The workspace changed: the open conversations read their newest page again; closed ones when reopened. */
    changed(stamp: string) {
      for (const threadId of open.keys()) readNewest(threadId, stamp);
    },

    /** Reads the page before the oldest read message; resolves when it is in (or when there is nothing to read). */
    loadOlder,

    info(threadId: string): HistoryInfo {
      const entry = entries.get(threadId);
      if (!entry) return NOT_LOADED;
      const first = entry.messages[0];
      return {
        loaded: true,
        hasOlder: entry.hasOlder,
        oldest: first ? { sentAt: first.sent_at, createdAt: first.created_at, id: first.id } : null,
        loadingOlder: readingOlder.has(threadId),
      };
    },

    /** Sign-out or another user: forget everything, and drop reads and new attempts still running or waiting. */
    clear() {
      generation++;
      entries.clear();
      readingNewest.clear();
      readingOlder.clear();
      olderNotBefore.clear();
      for (const timer of retries) clearTimeout(timer);
      retries.clear();
    },
  };
}
export type ThreadHistoryCache = ReturnType<typeof createThreadHistoryCache>;
