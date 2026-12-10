// Where a mailbox login was started, so /epost-klar can send the person back there. Browser-safe and pure:
// the caller passes the storage (sessionStorage, same tab only) and the clock.
export type ConnectOrigin = 'onboarding';

export const CONNECT_ORIGIN_KEY = 'estim.email-connect-origin';
/** The provider's sign-in link is valid 30 minutes; an older note is from an abandoned attempt. */
export const CONNECT_ORIGIN_TTL_MS = 30 * 60_000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Notes the starting place, or clears an older note when the login starts from the ordinary Kanaler page. */
export function rememberConnectOrigin(store: Store, origin: ConnectOrigin | null, now: number): void {
  try {
    if (origin) store.setItem(CONNECT_ORIGIN_KEY, JSON.stringify({ origin, at: now }));
    else store.removeItem(CONNECT_ORIGIN_KEY);
  } catch { /* storage unavailable: the person lands on Kanaler as before */ }
}

/** Reads the note once (it is removed) and ignores anything unknown, malformed or too old. */
export function takeConnectOrigin(store: Store, now: number): ConnectOrigin | null {
  try {
    const raw = store.getItem(CONNECT_ORIGIN_KEY);
    store.removeItem(CONNECT_ORIGIN_KEY);
    if (!raw) return null;
    const note = JSON.parse(raw) as { origin?: unknown; at?: unknown } | null;
    if (!note || note.origin !== 'onboarding' || typeof note.at !== 'number') return null;
    return note.at <= now && now - note.at <= CONNECT_ORIGIN_TTL_MS ? 'onboarding' : null;
  } catch { return null; }
}
