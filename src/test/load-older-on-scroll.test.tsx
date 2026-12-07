import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { useLoadOlderOnScroll } from '@/components/estim/thread-history-hook';

// Scrolling up to the oldest shown message loads more above it, and the message that was on top stays in place.
let fire: (visible: boolean) => void = () => {};
// Like the browser's: a disconnected observer reports nothing.
class FakeObserver {
  private cb: ((entries: { isIntersecting: boolean }[]) => void) | null;
  constructor(cb: (entries: { isIntersecting: boolean }[]) => void) { this.cb = cb; fire = visible => this.cb?.([{ isIntersecting: visible }]); }
  observe() {}
  disconnect() { this.cb = null; }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function List({ older, onMore }: { older: number; onMore: () => void }) {
  const [items, setItems] = useState(['c', 'd']);
  const list = useRef<HTMLDivElement>(null);
  const sentinel = useLoadOlderOnScroll({
    enabled: items.length < 2 + older,
    more: async () => { onMore(); setItems(i => ['a', 'b', ...i].slice(-(2 + older))); },
    list, deps: items.length,
  });
  return <div><div ref={sentinel} /><div ref={list}>{items.map(i => <p key={i} data-id={i}>{i}</p>)}</div></div>;
}

describe('loading older messages on scroll up', () => {
  it('loads when the top is reached, keeps the old top message in place, and stops when nothing is older', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    // The old top message ("c") sits at 100px before and 400px after two messages are added above it.
    let top = 100;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const y = this.dataset['id'] === 'c' ? top : 5000;
      return { top: y, bottom: y + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y, toJSON: () => ({}) } as DOMRect;
    });
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const onMore = vi.fn(() => { top = 400; });
    const view = render(<List older={2} onMore={onMore} />);
    await act(async () => { fire(true); });
    expect(onMore).toHaveBeenCalledTimes(1);
    expect(view.container.querySelectorAll('p')).toHaveLength(4);
    expect(scrollBy).toHaveBeenCalledWith(0, 300);
    await act(async () => { fire(true); });
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it('does nothing before the top is reached', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const onMore = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5020 } as DOMRect);
    render(<List older={2} onMore={onMore} />);
    await act(async () => { fire(false); });
    expect(onMore).not.toHaveBeenCalled();
  });
});
