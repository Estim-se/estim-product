// Ring estim: a quote built from a voice note may not be finally approved (Godkänn och skicka) while it still has
// lines without a catalogue price. Drafts can still be reviewed, edited and saved. Pure and browser-safe; the server
// check is in quote-approval.server.ts. Other quote workflows are not affected.

/** The marker the existing quote engine (build-quote.ts) puts on a line whose work has no catalogue moment. */
export const UNPRICED_MARKER = '(Ej i prislista)';

type Line = { t?: unknown; p?: unknown };

/**
 * Lines still waiting for a price: marked "Ej i prislista" by the quote engine and without a positive price.
 * A line the user has priced or removed is resolved.
 */
export function unresolvedPriceLines(lines: unknown): string[] {
  if (!Array.isArray(lines)) return [];
  return lines.flatMap(line => {
    if (!line || typeof line !== 'object') return [];
    const { t, p } = line as Line;
    if (typeof t !== 'string' || !t.includes(UNPRICED_MARKER)) return [];
    const price = typeof p === 'number' ? p : Number(p);
    if (Number.isFinite(price) && price > 0) return [];
    return [t.replace(UNPRICED_MARKER, '').trim() || t];
  });
}

/** The message shown when approval is blocked, or null when the quote may be approved. */
export function ringApprovalBlockMessage(lines: unknown): string | null {
  const open = unresolvedPriceLines(lines);
  if (open.length === 0) return null;
  const listed = open.slice(0, 5).join(', ') + (open.length > 5 ? ` och ${open.length - 5} till` : '');
  return `Offerten har rader utan pris från prislistan: ${listed}. Sätt pris eller ta bort raderna och spara offerten innan den godkänns.`;
}
