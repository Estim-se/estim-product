// SMS sending is not connected, so SMS conversations are hidden in real mode.
export function hideSmsThreads<T extends { id: string; ch: string }>(threads: T[], drafts: Record<string, { ch?: string } | undefined>): T[] {
  return threads.filter((t) => t.ch !== 'sms' && drafts[t.id]?.ch !== 'sms');
}
