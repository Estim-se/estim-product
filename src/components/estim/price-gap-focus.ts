// A price-notice link requests focus once, in this tab only, including across sign-in.
const KEY = 'estim:price-gap-focus';
const MAX_AGE = 30 * 60_000;
const listeners = new Set<() => void>();

export function requestPriceGapFocus(id: string, now = Date.now()) {
  try { sessionStorage.setItem(KEY, JSON.stringify({ id, at: now })); } catch { return; }
  listeners.forEach(listener => listener());
}

export function takePriceGapFocus(id: string, now = Date.now()): boolean {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw) as { id?: unknown; at?: unknown };
    if (typeof saved.at !== 'number' || now < saved.at || now - saved.at >= MAX_AGE) {
      sessionStorage.removeItem(KEY);
      return false;
    }
    if (saved.id !== id) return false;
    sessionStorage.removeItem(KEY);
    return true;
  } catch { return false; }
}

export function onPriceGapFocus(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
