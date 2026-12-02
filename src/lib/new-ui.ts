import { useEffect, useState } from 'react';

export type NewUiMode = 'off' | 'preview' | 'on' | 'default';
export type NewUiChoice = 'on' | 'off' | null;

/** Flag VITE_NEW_UI: off, opt-in preview, forced on, or default with a browser-local opt-out. */
export function newUiMode(flag: string | undefined): NewUiMode {
  return flag === 'on' || flag === 'preview' || flag === 'default' ? flag : 'off';
}

export const NEW_UI_STORAGE_KEY = 'estim.newUi';
const CHANGE_EVENT = 'estim:new-ui';

/** Forced modes ignore browser choices; default only needs an explicit opt-out. */
export function newUiActive(mode: NewUiMode, choice: NewUiChoice) {
  return mode === 'on' || (mode === 'preview' && choice === 'on') || (mode === 'default' && choice !== 'off');
}

export function readNewUiChoice(): NewUiChoice {
  try {
    const stored = window.localStorage.getItem(NEW_UI_STORAGE_KEY);
    return stored === '1' ? 'on' : stored === '0' ? 'off' : null;
  } catch {
    return null;
  }
}

export function saveNewUiChoice(on: boolean) {
  try {
    window.localStorage.setItem(NEW_UI_STORAGE_KEY, on ? '1' : '0');
  } catch {
    // Storage can be blocked; the choice then lasts only for this page view.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: on }));
}

/** The stored choice is read after mount, so server rendering and the first client render are the same. */
export function useNewUi(flag: string | undefined = import.meta.env['VITE_NEW_UI']): boolean {
  const mode = newUiMode(flag);
  const [choice, setChoice] = useState<NewUiChoice>(null);
  useEffect(() => {
    if (mode !== 'preview' && mode !== 'default') return;
    setChoice(readNewUiChoice());
    const onChange = (event: Event) => setChoice((event as CustomEvent<boolean>).detail ? 'on' : 'off');
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, [mode]);
  return newUiActive(mode, choice);
}
