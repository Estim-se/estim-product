// Pure helpers for the v2 settings page (VITE_NEW_UI). They only read form state; saving is unchanged.

export type MomentLike = { id?: string; name: string; unit: string; role?: string };

/** Indexes of the arbetsmoment whose name, unit or role contains every word of the query (case-insensitive). */
export function matchMoments(moments: readonly MomentLike[], query: string): number[] {
  const words = query.trim().toLocaleLowerCase('sv-SE').split(/\s+/).filter(Boolean);
  const all = moments.map((_, index) => index);
  if (!words.length) return all;
  return all.filter(index => {
    const m = moments[index];
    if (!m) return false;
    const text = `${m.name} ${m.unit} ${m.role ?? ''}`.toLocaleLowerCase('sv-SE');
    return words.every(word => text.includes(word));
  });
}

/** True when the form differs from what was last loaded or saved: name, company values or any arbetsmoment. */
export function hasUnsavedChanges<M extends { id?: string }>(
  snapshot: { name: string; values: string; moments: Map<string, string> },
  current: { name: string; values: unknown; moments: readonly M[] },
  momentKey: (m: M) => string,
): boolean {
  if (current.name !== snapshot.name) return true;
  if (JSON.stringify(current.values) !== snapshot.values) return true;
  return current.moments.some(m => !m.id || snapshot.moments.get(m.id) !== momentKey(m));
}

/** The save bar shows only on a section the form owns, and with the new look only while something has changed or a save is in progress or reported. */
export function saveBarVisible({ sectionOwned, v2, dirty, busy, message }: {
  sectionOwned: boolean; v2: boolean; dirty: boolean; busy: boolean; message: string;
}): boolean {
  if (!sectionOwned) return false;
  if (!v2) return true;
  return dirty || busy || Boolean(message);
}
