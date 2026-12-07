import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { SLOW_READ_MS, useHistoryArrived, useLoadOlderOnScroll, useShowAfter } from '@/components/estim/thread-history-hook';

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

describe('the reading text', () => {
  function Reading({ active }: { active: boolean }) {
    return useShowAfter(active) ? <p role="status">Hämtar meddelanden…</p> : null;
  }
  it('shows only when a read takes longer than 0.6 s, and goes away when it ends', () => {
    vi.useFakeTimers();
    try {
      const view = render(<Reading active />);
      act(() => { vi.advanceTimersByTime(SLOW_READ_MS - 1); });
      expect(view.queryByRole('status')).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(view.getByRole('status').textContent).toBe('Hämtar meddelanden…');
      view.rerender(<Reading active={false} />);
      expect(view.queryByRole('status')).toBeNull();
      // A quick read never shows it.
      view.rerender(<Reading active />);
      act(() => { vi.advanceTimersByTime(300); });
      view.rerender(<Reading active={false} />);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(view.queryByRole('status')).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('the newest messages read after the view opened', () => {
  it('are reported once, and never when they were already there when the view opened', () => {
    const arrived = vi.fn();
    function View({ loaded }: { loaded: boolean }) { useHistoryArrived(loaded, arrived); return null; }
    const view = render(<View loaded={false} />);
    expect(arrived).not.toHaveBeenCalled();
    view.rerender(<View loaded />);
    view.rerender(<View loaded />);
    expect(arrived).toHaveBeenCalledTimes(1);
    view.unmount();
    // Outside lazy mode, or kept from an earlier opening: nothing to land on again.
    render(<View loaded />);
    expect(arrived).toHaveBeenCalledTimes(1);
  });
});
