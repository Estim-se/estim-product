// Pure rules for the Inkorg thread view (new look); browser-safe, no DOM access.

/** How many of the newest messages show before "Visa tidigare meddelanden". */
export const VISIBLE_RECENT_DESKTOP = 20;
export const VISIBLE_RECENT_MOBILE = 10;
export const visibleRecent = (mobile: boolean) => (mobile ? VISIBLE_RECENT_MOBILE : VISIBLE_RECENT_DESKTOP);

/** Share of the screen height you must scroll past the draft before it folds into the compact bar. */
export const COMPACT_AFTER = 0.4;

/**
 * Whether the draft shows as the compact bottom bar.
 * `below` is how far the draft's top edge sits below the bottom of the screen (px, negative when visible).
 * Separate on/off thresholds so small scrolls while reading never make it flicker.
 */
export function nextDraftCompact(prev: boolean, below: number, viewportH: number): boolean {
  if (prev) return below > 0;
  return below > viewportH * COMPACT_AFTER;
}
