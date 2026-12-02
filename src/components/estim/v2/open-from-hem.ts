// One-shot hand-off: Hem asks the inbox to open the selected conversation directly (full screen on mobile).
let pending = false;
export function markOpenFromHem() { pending = true; }
export function consumeOpenFromHem(): boolean { const p = pending; pending = false; return p; }
