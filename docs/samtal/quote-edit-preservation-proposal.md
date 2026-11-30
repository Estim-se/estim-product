# Proposal: keep manual quote edits across AI-generated versions (P1-1, not implemented)

**Status:** proposal. This changes the shared quote engine, which also serves email and WhatsApp, so it needs approval and a reviewed SQL change before anything is built.

## Problem

When a new message or voice note arrives, `interpret-request` rebuilds the quote lines from the whole conversation, and `estim_job_quote` saves them as a new version. The new version holds only the AI's lines and resets `owners` to 1, `add_on` to false and `prisform` to `ungefar`.

Earlier versions are kept, but the following disappear from the current version:
- a price set by hand (for example on an *Ej i prislista* line);
- a corrected quantity;
- a manually added or removed line;
- an optional item;
- the ROT owner count;
- a changed price form.

## Proposal

**Base the new version on the current version, not on the AI alone.** Lines are compared by a stable key: `moment_id` and line type, or the normalised name for a line without a catalogue item.

| Line in the current version | What the new version gets |
|---|---|
| Unchanged since the last AI version (the AI owns it) | The AI's new line (new quantity, or removed if the AI no longer lists it) |
| Price edited by hand | The manual price is kept. The quantity follows the AI only if the quantity was not edited by hand. |
| Quantity edited by hand | Kept. If the AI now proposes another quantity, the line is flagged *"AI föreslår N – kontrollera"*. |
| Added by hand | Kept as it is. |
| Removed by hand (it was in the last AI version) | Stays removed, unless the newest message explicitly adds it again. That case is flagged. |
| New from the AI | Added. |

**Settings:** `owners` (ROT), optional items (`add_on`) and `prisform` are copied from the current version. Only a manual change sets them. Approximate pricing (`ungefar`) stays the default for a quote's first version.

**Knowing what was manual:** compare the current version with the last version written by the AI. The audit log already marks it (`by: ai`). Alternatively, a per-line `origin` marker (`ai` or `manual`) is set when a person saves the quote. The marker is simpler and more robust, and needs no new table, only a field inside the existing `lines` JSON.

## Where

- `estim_job_quote` (SQL): build the merged version in one transaction under the existing company and thread lock. This is a reviewed SQL proposal in `docs/`, applied by Lovable.
- `interpret-request`: unchanged, apart from passing the AI's lines.
- `estim_quote` (manual save): sets `origin: 'manual'` on changed lines.

## Tests (before building)

- a manual price on an unpriced line survives a follow-up;
- a manually corrected quantity survives, and an AI disagreement is flagged;
- a manually removed line stays removed;
- `owners`, `add_on` and `prisform` survive;
- an AI-owned line follows the AI;
- version history unchanged;
- the parity test between the server calculation and `src/lib/quote.ts` still passes;
- email and WhatsApp quote tests unchanged.
