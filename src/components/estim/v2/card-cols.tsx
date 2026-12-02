import { useEffect, useState } from 'react';

type Cols = 1 | 2 | 3;

/** Pure: the user's stored choice wins; otherwise as many columns as there are cards, at most 3. */
export function effectiveCols(stored: Cols | null, count: number): Cols {
  if (stored) return stored;
  return Math.min(3, Math.max(1, count)) as Cols;
}

/** "Kort per rad" choice, remembered per browser under `storageKey`. */
export function useCardCols(storageKey: string, count: number) {
  const [stored, setStored] = useState<Cols | null>(null);
  useEffect(() => {
    try { const v = Number(window.localStorage.getItem(storageKey)); if (v === 1 || v === 2 || v === 3) setStored(v); } catch { /* ignore */ }
  }, [storageKey]);
  const cols = effectiveCols(stored, count);
  const next = (cols === 3 ? 1 : cols + 1) as Cols;
  const choose = () => { setStored(next); try { window.localStorage.setItem(storageKey, String(next)); } catch { /* not stored on this device */ } };
  const button = <button type="button" className="v2-cols-btn" aria-label={`${cols} kort per rad, byt till ${next}`} title={`${cols} kort per rad`} onClick={choose}>
    <span className="v2-cols-icon">{Array.from({ length: cols }, (_, i) => <span key={i} />)}</span>
  </button>;
  return { cols, button };
}
