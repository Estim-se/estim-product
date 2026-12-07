// LAZY_INBOX: the workspace read holds only what the lists show; an opened conversation's history
// (getThreadHistory) is merged in here, so every existing consumer of WorkspaceData sees the full conversation.
// Browser-safe and pure.
import type { WorkspaceData } from "./real.functions";

export interface ThreadHistory {
  messages: WorkspaceData["messages"];
  quotes: WorkspaceData["quotes"];
  audit: WorkspaceData["audit"];
}

function union<T extends { id: string }>(base: readonly T[], extra: readonly T[]): T[] {
  // The workspace read is newer than a history read made earlier, so its rows win.
  const byId = new Map<string, T>();
  for (const row of extra) byId.set(row.id, row);
  for (const row of base) byId.set(row.id, row);
  return [...byId.values()];
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The workspace with the loaded histories merged in, in the same order the full read returns. */
export function mergeThreadHistory(data: WorkspaceData, histories: ReadonlyMap<string, ThreadHistory>): WorkspaceData {
  if (!data.lazy || histories.size === 0) return data;
  const threads = new Set(data.threads.map((t) => t.id));
  const extra = [...histories.entries()].filter(([id]) => threads.has(id)).map(([, h]) => h);
  if (!extra.length) return data;
  const messages = union(data.messages, extra.flatMap((h) => h.messages)).sort(
    (a, b) => byText(a.sent_at, b.sent_at) || byText(a.created_at, b.created_at) || byText(a.id, b.id),
  );
  const quotes = union(data.quotes, extra.flatMap((h) => h.quotes)).sort(
    (a, b) => b.version - a.version || byText(b.created_at, a.created_at),
  );
  const audit = union(data.audit, extra.flatMap((h) => h.audit)).sort(
    (a, b) => byText(b.created_at, a.created_at) || byText(b.id, a.id),
  );
  return { ...data, messages, quotes, audit };
}
