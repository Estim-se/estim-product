import { useEffect, useState } from 'react';
import { WandSparkles } from 'lucide-react';

/** "Kort per rad": automatic (as many as fit, at most 3; set in v2.css by the grid's width) or a fixed 1, 2 or 3. */
export type ColsChoice = 'auto' | 1 | 2 | 3;

const LABELS: Record<ColsChoice, string> = { auto: 'Automatiskt', 1: '1 kort per rad', 2: '2 kort per rad', 3: '3 kort per rad' };

/** Pure: the button's next choice, in the order Automatiskt → 1 → 2 → 3 → Automatiskt. */
export function nextColsChoice(choice: ColsChoice): ColsChoice {
  return choice === 'auto' ? 1 : choice === 3 ? 'auto' : (choice + 1) as ColsChoice;
}

/** Pure: a stored 1, 2 or 3 is a person's fixed choice; anything else (nothing stored) is automatic. */
export function parseColsChoice(value: string | null): ColsChoice {
  const n = Number(value);
  return n === 1 || n === 2 || n === 3 ? n : 'auto';
}

/** The choice, remembered per browser under `storageKey`; the round button steps to the next one. A fixed choice
 * stays until the person steps back to Automatiskt, which forgets it; small screens always show one card per row and
 * hide the button. */
export function useCardCols(storageKey: string) {
  const [choice, setChoice] = useState<ColsChoice>('auto');
  useEffect(() => {
    try { setChoice(parseColsChoice(window.localStorage.getItem(storageKey))); } catch { /* not stored on this device */ }
  }, [storageKey]);
  const choose = (next: ColsChoice) => {
    setChoice(next);
    try {
      if (next === 'auto') window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, String(next));
    } catch { /* not stored on this device */ }
  };
  const next = nextColsChoice(choice);
  const button = <button type="button" className="v2-cols-btn" aria-label={`Kort per rad: ${LABELS[choice]}, byt till ${LABELS[next].toLowerCase()}`} title={`Kort per rad: ${LABELS[choice]}`} onClick={() => choose(next)}>
    {choice === 'auto'
      ? <WandSparkles className="v2-cols-auto" aria-hidden="true" />
      : <span className="v2-cols-icon">{Array.from({ length: choice }, (_, i) => <span key={i} />)}</span>}
  </button>;
  return { cols: choice, button };
}
