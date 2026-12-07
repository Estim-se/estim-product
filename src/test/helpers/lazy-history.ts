// LAZY_INBOX: what the three conversation views need to be tested as the workspace gives it while an open
// conversation's newest messages are still being read (loaded false), and once they are in (true).
import { initialThreads, type Thread } from '@/data/inbox';
import type { Workspace } from '@/components/estim/workspace-context';

export function history(loaded: boolean): Workspace {
  return {
    mode: 'real', setMode: () => {}, signedIn: true, loading: false, error: '', data: null,
    realStore: {} as Workspace['realStore'],
    refresh: async () => undefined, mutate: async () => ({}), signOut: async () => {},
    openThreadHistory: () => () => {},
    threadHistoryLoaded: () => loaded,
    threadHistoryInfo: () => ({ loaded, hasOlder: false, oldest: null, loadingOlder: false }),
    loadOlderMessages: async () => {},
  };
}

export function demoThread(): Thread {
  const thread = initialThreads()[0];
  if (!thread) throw new Error('Missing demo thread');
  return thread;
}

/** A scroll container 400 px high whose conversation is 900 px, and grows to 1400 px when its older messages arrive. */
export function scrollable(el: HTMLElement) {
  Object.defineProperties(el, { clientHeight: { value: 400 }, scrollHeight: { value: 900, configurable: true } });
  return { grows: () => Object.defineProperty(el, 'scrollHeight', { value: 1400, configurable: true }) };
}
