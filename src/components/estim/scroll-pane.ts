// A view's content scrolls either with the page or in a pane of its own (a box with its own scrollbar, as the Inkorg
// columns from 1280px). These measure an element against whatever scrolls it, so the view reads the same in both.
// Without a layout (tests), and on a page that has no pane, the page is what scrolls.
import { useEffect, useLayoutEffect, type RefObject } from 'react';

/** The box that scrolls `el` inside the page, or null when the page itself scrolls it. */
export function scrollPane(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node && node !== document.body; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return null;
}

/** What shows `el`: the visible box of its pane, or the window's when the page scrolls. Viewport pixels, top and bottom edge. */
export function scrollPort(el: HTMLElement | null): { top: number; bottom: number } {
  const pane = scrollPane(el);
  if (!pane) return { top: 0, bottom: window.innerHeight };
  // The pane's borders are outside what scrolls into view.
  const box = pane.getBoundingClientRect();
  const bottomBorder = pane.offsetHeight - pane.clientHeight - pane.clientTop;
  return { top: box.top + pane.clientTop, bottom: box.bottom - bottomBorder };
}

/** How far (px) what shows `el` is scrolled down: the scroll position of its pane, or of the page. */
export function scrolledDown(el: HTMLElement | null): number {
  return scrollPane(el)?.scrollTop ?? window.scrollY;
}

/** Runs `measure` whenever the content may have moved: the page or any pane scrolled, or the window was resized. */
export function useOnScroll(measure: () => void) {
  useEffect(() => {
    // A pane's scroll event does not bubble; the capture phase still brings it to the document.
    const options: AddEventListenerOptions = { capture: true, passive: true };
    document.addEventListener('scroll', measure, options);
    window.addEventListener('resize', measure);
    return () => {
      document.removeEventListener('scroll', measure, options);
      window.removeEventListener('resize', measure);
    };
  }, [measure]);
}

/**
 * In a pane, what was scrolled to its end stays there while the content gets its final size (late reads, web fonts),
 * as long as the person has not left the end: `atEnd` says whether they are still there, `keep` scrolls back.
 * On a page that scrolls itself this does nothing.
 */
export function useStayAtPaneEnd(target: RefObject<HTMLElement | null>, atEnd: RefObject<boolean>, keep: () => void) {
  useLayoutEffect(() => {
    let pane: HTMLElement | null = null;
    let sizes: ResizeObserver | undefined;
    let changes: MutationObserver | undefined;
    // Which box scrolls the content follows the window's width, as the layout does.
    const follow = () => {
      const box = scrollPane(target.current);
      if (box === pane) return;
      pane = box;
      sizes?.disconnect();
      changes?.disconnect();
      if (!box || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => { if (atEnd.current) keep(); });
      sizes = observer;
      // The pane itself: the window, or a header above it, changed size.
      observer.observe(box);
      // Its direct content: cards and fields come and go, so each is watched from the moment it is there.
      const watch = () => { for (const el of box.children) if (el instanceof HTMLElement) observer.observe(el); };
      watch();
      changes = new MutationObserver(watch);
      changes.observe(box, { childList: true });
    };
    follow();
    window.addEventListener('resize', follow);
    return () => {
      sizes?.disconnect();
      changes?.disconnect();
      window.removeEventListener('resize', follow);
    };
  }, [target, atEnd, keep]);
}
