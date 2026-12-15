import { useEffect, useState } from 'react';

/**
 * The send button. One tap: it says "Skicka" and sends, with the same blocks as before.
 * `twoStep` keeps the older two taps, where the first only shows "Skicka" (approve) and the second sends; it resets
 * after a few seconds or on blur. Plan item 3 leaves that only on Hem in the mobile view.
 */
export function useConfirmSend(send: () => void, twoStep = false, resetMs = 4000) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), resetMs);
    return () => clearTimeout(t);
  }, [armed, resetMs]);
  if (!twoStep) return { armed: false, label: 'Skicka' as const, onClick: send, reset: () => {} };
  return {
    armed,
    label: (armed ? 'Skicka' : 'Godkänn') as 'Skicka' | 'Godkänn',
    onClick: () => { if (armed) { setArmed(false); send(); } else setArmed(true); },
    reset: () => setArmed(false),
  };
}
