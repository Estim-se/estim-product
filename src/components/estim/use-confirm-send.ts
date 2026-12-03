import { useEffect, useState } from 'react';

/** Two-step send: first tap shows "Skicka" (approve), second tap sends. Resets after a few seconds or on blur. */
export function useConfirmSend(send: () => void, resetMs = 4000) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), resetMs);
    return () => clearTimeout(t);
  }, [armed, resetMs]);
  return {
    armed,
    label: armed ? 'Skicka' : 'Godkänn',
    onClick: () => { if (armed) { setArmed(false); send(); } else setArmed(true); },
    reset: () => setArmed(false),
  };
}
