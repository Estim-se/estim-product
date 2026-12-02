import { useEffect, useState } from 'react';

export type NewUiMode = 'off' | 'preview' | 'on';

/** Flag VITE_NEW_UI: 'off' (default), 'preview' (each person opts in) or 'on'. Anything else is 'off'. */
export function newUiMode(flag: string | undefined): NewUiMode {
  return flag === 'on' || flag === 'preview' ? flag : 'off';
}

export const NEW_UI_STORAGE_KEY = 'estim.newUi';
const CHANGE_EVENT = 'estim:new-ui';

/** Whether the new look is used: always in 'on', only after opting in during 'preview', never in 'off'. */
export function newUiActive(mode: NewUiMode, optedIn: boolean) {
  return mode === 'on' || (mode === 'preview' && optedIn);
}

export function readNewUiChoice(): boolean {
  try {
    return window.localStorage.getItem(NEW_UI_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveNewUiChoice(on: boolean) {
  try {
    if (on) window.localStorage.setItem(NEW_UI_STORAGE_KEY, '1');
    else window.localStorage.removeItem(NEW_UI_STORAGE_KEY);
  } catch {
    // Storage can be blocked; the choice then lasts only for this page view.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: on }));
}

/** The stored choice is read after mount, so server rendering and the first client render are the same. */
export function useNewUi(flag: string | undefined = import.meta.env['VITE_NEW_UI']): boolean {
  const mode = newUiMode(flag);
  const [optedIn, setOptedIn] = useState(false);
  useEffect(() => {
    if (mode !== 'preview') return;
    setOptedIn(readNewUiChoice());
    const onChange = (event: Event) => setOptedIn(Boolean((event as CustomEvent<boolean>).detail));
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, [mode]);
  return newUiActive(mode, optedIn);
}
