import { auditEvent } from './real-presentation';

export type AuditPeriod = 'all' | 'today' | '7d' | '30d';

export interface AuditItemLike {
  id: string;
  created_at: string;
  event: string;
  actor_name: string;
  approved_name: string;
}

export interface AuditFilter {
  query: string;
  event: string;
  person: string;
  period: AuditPeriod;
}

export const AUDIT_PERIODS: readonly { id: AuditPeriod; label: string }[] = [
  { id: 'all', label: 'Alla tider' },
  { id: 'today', label: 'Idag' },
  { id: '7d', label: 'Senaste 7 dagarna' },
  { id: '30d', label: 'Senaste 30 dagarna' },
];

export function auditEventOptions(items: readonly AuditItemLike[]): string[] {
  return [...new Set(items.map(i => i.event).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'sv-SE'));
}

export function auditPersonOptions(items: readonly AuditItemLike[]): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (item.actor_name?.trim()) names.add(item.actor_name.trim());
    if (item.approved_name?.trim()) names.add(item.approved_name.trim());
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'sv-SE'));
}

function matchesPeriod(createdAt: string, period: AuditPeriod, now: Date): boolean {
  if (period === 'all') return true;
  const ts = new Date(createdAt);
  if (!Number.isFinite(ts.getTime())) return false;
  if (period === 'today') {
    return ts.getFullYear() === now.getFullYear() && ts.getMonth() === now.getMonth() && ts.getDate() === now.getDate();
  }
  const days = period === '7d' ? 7 : 30;
  return now.getTime() - ts.getTime() <= days * 86_400_000;
}

export function filterAuditItems<T extends AuditItemLike>(
  items: readonly T[],
  filter: AuditFilter,
  now: Date = new Date(),
): T[] {
  const words = filter.query.trim().toLocaleLowerCase('sv-SE').split(/\s+/).filter(Boolean);
  return items.filter(item => {
    if (filter.event && item.event !== filter.event) return false;
    if (filter.person && item.actor_name.trim() !== filter.person && item.approved_name.trim() !== filter.person) return false;
    if (!matchesPeriod(item.created_at, filter.period, now)) return false;
    if (!words.length) return true;
    const parsed = new Date(item.created_at);
    const dateText = Number.isFinite(parsed.getTime()) ? parsed.toLocaleString('sv-SE') : item.created_at;
    const text = `${auditEvent(item)} ${item.event} ${item.actor_name} ${item.approved_name} ${dateText}`.toLocaleLowerCase('sv-SE');
    return words.every(word => text.includes(word));
  });
}
