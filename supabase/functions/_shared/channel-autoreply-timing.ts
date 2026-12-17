// When an automatic channel reply may go out: the company's wait, its quiet hours (Swedish time) and, for WhatsApp,
// the 24-hour free-text window. Zero dependencies: shared by the Edge enqueue hook and the app's sending worker.

export const WHATSAPP_WINDOW_MINUTES = 24 * 60;
/** Free-text WhatsApp replies must be sent at least this long before the window closes (cron runs every 2 minutes). */
export const WHATSAPP_SEND_MARGIN_MINUTES = 30;
/** The longest WhatsApp wait: 22 hours leaves two hours of the window for sending and retries. */
export const WHATSAPP_WAIT_MAX_MINUTES = 22 * 60;
/** A reply moved ahead of the quiet hours goes out this long before they start. */
export const QUIET_BEFORE_MARGIN_MINUTES = 15;
export const QUIET_TIME_ZONE = 'Europe/Stockholm';
/** Quiet hours last at least 30 minutes and at most 12 hours. */
export const QUIET_MIN_MINUTES = 30;
export const QUIET_MAX_MINUTES = 12 * 60;

/** AUTOREPLY_NATURAL_DELAY: a reply that would go out at once waits this long after the customer's message instead. */
export const NATURAL_DELAY_MINUTES = { min: 2, max: 5 } as const;

/**
 * The wait for one reply, between NATURAL_DELAY_MINUTES.min and .max, in whole seconds. It is derived from the seed
 * (the customer message's id), so the same message always gets the same wait and a retry never moves the time.
 */
export function naturalDelayMs(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  const span = (NATURAL_DELAY_MINUTES.max - NATURAL_DELAY_MINUTES.min) * 60;
  return (NATURAL_DELAY_MINUTES.min * 60 + (h % (span + 1))) * 1000;
}

export interface QuietHours { from: number; to: number }

const DAY = 24 * 60;
const MINUTE_MS = 60_000;
const addMinutes = (d: Date, m: number) => new Date(d.getTime() + m * MINUTE_MS);
const floorMinute = (d: Date) => new Date(Math.floor(d.getTime() / MINUTE_MS) * MINUTE_MS);

const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: QUIET_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Minutes after local midnight in Swedish time. */
export function localMinutes(d: Date): number {
  const parts = formatter.formatToParts(d);
  const hour = Number(parts.find(p => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find(p => p.type === 'minute')?.value ?? 0);
  return (hour % 24) * 60 + minute;
}

/** A usable quiet period, or null for off/invalid values (which must never block or move a reply). */
export function quietHours(from: unknown, to: unknown): QuietHours | null {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
  const f = from as number, t = to as number;
  if (f < 0 || f >= DAY || t < 0 || t >= DAY || f === t) return null;
  const length = (t - f + DAY) % DAY;
  return length >= QUIET_MIN_MINUTES && length <= QUIET_MAX_MINUTES ? { from: f, to: t } : null;
}

export function inQuiet(d: Date, q: QuietHours): boolean {
  const m = localMinutes(d);
  return q.from < q.to ? m >= q.from && m < q.to : m >= q.from || m < q.to;
}

/** The first minute after the quiet period that contains d. */
export function quietEnd(d: Date, q: QuietHours): Date {
  let t = floorMinute(addMinutes(d, (q.to - localMinutes(d) + DAY) % DAY));
  // A daylight-saving change can land inside the period; step until it is over.
  for (let i = 0; i < 120 && inQuiet(t, q); i++) t = addMinutes(t, 1);
  return t;
}

/** The first minute of the quiet period that contains d. */
export function quietStart(d: Date, q: QuietHours): Date {
  return floorMinute(addMinutes(d, -((localMinutes(d) - q.from + DAY) % DAY)));
}

/**
 * The time to send a reply that is due at `due`, or null when it cannot go out automatically (it stays a draft).
 * Outside quiet hours the reply goes at its due time. Inside, it waits until they end; for WhatsApp, when the window
 * would close first, it goes out shortly before the quiet hours start instead, and never later than `latest`.
 */
export function planSendTime(i: { due: Date; now: Date; quiet: QuietHours | null; latest: Date | null }): Date | null {
  const t = i.due > i.now ? i.due : i.now;
  if (i.latest && t > i.latest) return null;
  if (!i.quiet || !inQuiet(t, i.quiet)) return t;
  const after = quietEnd(t, i.quiet);
  if (!i.latest || after <= i.latest) return after;
  // The window closes during the quiet hours: send before they start, if they have not started yet.
  if (inQuiet(i.now, i.quiet)) return null;
  const before = addMinutes(quietStart(t, i.quiet), -QUIET_BEFORE_MARGIN_MINUTES);
  return before > i.now ? before : i.now;
}

/** The due time before quiet hours: WhatsApp waits `wait` minutes (or, for older settings, `lead` before closing). */
export function dueTime(i: { channel: 'whatsapp' | 'email'; mode: 'always' | 'deadline'; lastCustomerAt: Date; now: Date; waitMinutes: number; leadMinutes: number | null; naturalDelayMs?: number | undefined }): Date {
  if (i.mode === 'always') {
    // AUTOREPLY_NATURAL_DELAY: not at once, but a few minutes after the customer wrote; never earlier than now.
    const natural = i.naturalDelayMs ? new Date(i.lastCustomerAt.getTime() + i.naturalDelayMs) : i.now;
    return natural > i.now ? natural : i.now;
  }
  if (i.channel === 'whatsapp' && i.leadMinutes !== null) return addMinutes(i.lastCustomerAt, WHATSAPP_WINDOW_MINUTES - i.leadMinutes);
  return addMinutes(i.lastCustomerAt, i.waitMinutes);
}

/** The latest moment a WhatsApp free-text reply may be sent; email has none. */
export function latestSendTime(channel: 'whatsapp' | 'email', lastCustomerAt: Date): Date | null {
  return channel === 'whatsapp' ? addMinutes(lastCustomerAt, WHATSAPP_WINDOW_MINUTES - WHATSAPP_SEND_MARGIN_MINUTES) : null;
}
