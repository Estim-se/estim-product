// LAZY_INBOX: a view that shows a conversation's whole history (thread view, quote conversation, drawer history)
// marks it open, so the workspace reads its newest messages, quote versions and events and keeps them current while
// open; scrolling up reads older pages. A no-op outside lazy mode, in demo mode and without a workspace provider
// (isolated component tests).
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { WorkspaceContext } from './workspace-context';

/** Marks the conversation open while mounted; true once its newest messages are in the workspace. */
export function useThreadHistory(threadId: string | null | undefined): boolean {
  const workspace = useContext(WorkspaceContext);
  const open = workspace?.openThreadHistory;
  const real = workspace?.mode === 'real';
  useEffect(() => {
    if (!threadId || !real || !open) return;
    return open(threadId);
  }, [threadId, real, open]);
  return !threadId || !real || !workspace?.threadHistoryLoaded || workspace.threadHistoryLoaded(threadId);
}

/** Where the shown conversation starts while older messages are not read: messages before it are left out. */
export function useOlderMessagesStart(threadId: string): string | null {
  const workspace = useContext(WorkspaceContext);
  const info = workspace?.mode === 'real' ? workspace.threadHistoryInfo?.(threadId) : undefined;
  return info?.hasOlder ? info.oldest?.sentAt ?? null : null;
}

/**
 * LAZY_INBOX: runs `arrived` when the conversation's newest messages have been read after the view opened without them
 * (a first opening), so the view can land at the end again; never when they were already there at mounting (outside
 * lazy mode, or kept from an earlier opening).
 */
export function useHistoryArrived(loaded: boolean, arrived: () => void) {
  const wasLoaded = useRef(loaded);
  useLayoutEffect(() => {
    if (!loaded || wasLoaded.current) return;
    wasLoaded.current = true;
    arrived();
  }, [loaded, arrived]);
}

const scrollParent = (el: HTMLElement | null): HTMLElement | null => {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
};

/**
 * A sentinel above the oldest shown message. When it scrolls into view, `more` runs (reveal folded messages, or read
 * the page before them), and the message that was on top stays where it was on screen.
 * `list` is the element holding the messages; its first child is the message kept in place.
 */
export function useLoadOlderOnScroll(opts: { enabled: boolean; more: () => Promise<void> | void; list: RefObject<HTMLElement | null>; deps: unknown }): RefObject<HTMLDivElement | null> {
  const sentinel = useRef<HTMLDivElement | null>(null);
  const pending = useRef<{ el: Element; top: number } | null>(null);
  const busy = useRef(false);
  const { enabled, more, list } = opts;
  const run = useCallback(async () => {
    if (busy.current || !enabled) return;
    busy.current = true;
    const first = list.current?.firstElementChild ?? null;
    pending.current = first ? { el: first, top: first.getBoundingClientRect().top } : null;
    try { await more(); } finally { busy.current = false; }
  }, [enabled, more, list]);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !enabled || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) void run(); }, { rootMargin: '200px 0px 0px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, run]);
  // After older messages render above, move the scroll by as much as the old top message moved.
  useLayoutEffect(() => {
    const saved = pending.current;
    if (!saved || !saved.el.isConnected) return;
    pending.current = null;
    const moved = saved.el.getBoundingClientRect().top - saved.top;
    if (!moved) return;
    const parent = scrollParent(saved.el as HTMLElement);
    if (parent) parent.scrollTop += moved; else window.scrollBy(0, moved);
  }, [opts.deps]);
  // A short page can leave the sentinel in view, and the observer only reports changes: look again after each load.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !enabled || typeof IntersectionObserver === 'undefined') return;
    const box = el.getBoundingClientRect();
    if (box.bottom >= -200 && box.top <= window.innerHeight) void run();
  }, [opts.deps, enabled, run]);
  return sentinel;
}

/** How long a read may take before the view says it is reading (slow network): quick reads never flash a text. */
export const SLOW_READ_MS = 600;

/** True once `active` has stayed true for `ms`; false again as soon as it ends. */
export function useShowAfter(active: boolean, ms = SLOW_READ_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    const timer = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && shown;
}
