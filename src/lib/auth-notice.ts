/** One-time notice shown on the sign-in page after the app signed the person out on its own. */
const KEY = 'estim-sign-out-notice';
export const REMOVED_NOTICE = 'Du har tagits bort från företaget.';
export const SIGNED_OUT_NOTICE = 'Du har loggats ut.';
const KNOWN = new Set([REMOVED_NOTICE, SIGNED_OUT_NOTICE]);

function sessionStore(storage?: Storage): Storage | undefined {
  return storage ?? (typeof window === 'undefined' ? undefined : window.sessionStorage);
}

export function setSignOutNotice(text: string, storage?: Storage): void {
  try {
    sessionStore(storage)?.setItem(KEY, text);
  } catch {
    // Storage can be blocked; the sign-out itself still happens.
  }
}

/** Reads and removes the notice; only the app's own texts are returned. */
export function takeSignOutNotice(storage?: Storage): string {
  try {
    const store = sessionStore(storage);
    const value = store?.getItem(KEY) ?? '';
    store?.removeItem(KEY);
    return KNOWN.has(value) ? value : '';
  } catch {
    return '';
  }
}
