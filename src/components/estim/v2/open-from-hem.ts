// One-shot hand-off: Hem and the search ask the inbox to open the selected conversation directly (full screen on mobile).
let pending = false;
const listeners = new Set<() => void>();
/** An inbox that is already on screen is told at once; otherwise the next inbox to mount picks the request up. */
export function markOpenFromHem() {
  if (listeners.size === 0) { pending = true; return; }
  listeners.forEach(listener => listener());
}
export function consumeOpenFromHem(): boolean { const p = pending; pending = false; return p; }
export function onOpenFromHem(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
