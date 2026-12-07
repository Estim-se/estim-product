// Unified Swedish timestamp formatting (always Europe/Stockholm, 24-hour clock).
// Used across messages, threads, inbox lists, event timelines, Hem and Offerter.

export const SWEDISH_TIME_ZONE = 'Europe/Stockholm';

const CLOCK_FMT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: SWEDISH_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const DAY_PARTS_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: SWEDISH_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const MONTH_SHORT_FMT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: SWEDISH_TIME_ZONE,
  month: 'short',
});

const FULL_FMT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: SWEDISH_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

function stockholmParts(d: Date): { year: number; month: number; day: number } {
  const parts = DAY_PARTS_FMT.formatToParts(d);
  return {
    year: Number(parts.find(p => p.type === 'year')?.value ?? 0),
    month: Number(parts.find(p => p.type === 'month')?.value ?? 1),
    day: Number(parts.find(p => p.type === 'day')?.value ?? 1),
  };
}

function calendarDayNumber(p: { year: number; month: number; day: number }): number {
  return Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000);
}

/**
 * Formats an ISO timestamp or Date in Swedish time (`Europe/Stockholm`, 24h):
 * - Today: "Idag 14:32" (or "idag 14:32" with `{ lowercase: true }`)
 * - Yesterday: "Igår 09:15" (or "igår 09:15")
 * - Earlier this year: "4 dec 11:20"
 * - Earlier years: "28 dec 2025 16:05"
 */
export function formatSwedishTimestamp(
  value: string | Date | null | undefined,
  now: Date = new Date(),
  options: { lowercase?: boolean } = {},
): string {
  const d = toDate(value);
  if (!d) return '';
  const target = stockholmParts(d);
  const current = stockholmParts(now);
  const clock = CLOCK_FMT.format(d);
  const dayDiff = calendarDayNumber(current) - calendarDayNumber(target);
  if (dayDiff === 0) return `${options.lowercase ? 'idag' : 'Idag'} ${clock}`;
  if (dayDiff === 1) return `${options.lowercase ? 'igår' : 'Igår'} ${clock}`;
  const month = MONTH_SHORT_FMT.format(d).replace(/\.$/, '');
  if (target.year === current.year) return `${target.day} ${month} ${clock}`;
  return `${target.day} ${month} ${target.year} ${clock}`;
}

/** Full Swedish date and 24h time for tooltips (`YYYY-MM-DD HH:MM`), or undefined if invalid. */
export function formatFullSwedishDateTime(value: string | Date | null | undefined): string | undefined {
  const d = toDate(value);
  if (!d) return undefined;
  return FULL_FMT.format(d).replace(',', '');
}
