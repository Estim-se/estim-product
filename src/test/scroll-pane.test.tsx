import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRef, type RefObject } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { scrollPane, scrollPort, scrolledDown, useOnScroll, useStayAtPaneEnd } from '@/components/estim/scroll-pane';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// jsdom has no layout: the test says which boxes scroll (a selector, or the boxes themselves) and where they are.
// The rest of every style stays jsdom's, as far as Testing Library and its matchers need it.
const computedStyle = window.getComputedStyle.bind(window);
function layout(scrolling: string | Element[], boxes = new Map<Element, { top: number; bottom: number }>()) {
  const scrolls = (el: Element) => (typeof scrolling === 'string' ? el.matches(scrolling) : scrolling.includes(el));
  vi.spyOn(window, 'getComputedStyle').mockImplementation(el => {
    const style = computedStyle(el);
    Object.defineProperty(style, 'overflowY', { value: scrolls(el) ? 'auto' : 'visible', configurable: true });
    return style;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = boxes.get(this);
    return box ? { top: box.top, bottom: box.bottom, height: box.bottom - box.top } as DOMRect : { top: 0, bottom: 0, height: 0 } as DOMRect;
  });
}

describe('scrollPane', () => {
  it('is the nearest box that scrolls, and the page when no box does', () => {
    render(<div className="outer"><div className="inner"><span id="el" /></div></div>);
    const el = document.getElementById('el')!, inner = document.querySelector('.inner')!, outer = document.querySelector('.outer')!;
    layout([outer]);
    expect(scrollPane(el)).toBe(outer);
    layout([inner, outer]);
    expect(scrollPane(el)).toBe(inner);
    layout([]);
    expect(scrollPane(el)).toBeNull();
    expect(scrollPane(null)).toBeNull();
  });

  it('never takes the document for a box, even where it always has a scrollbar', () => {
    render(<div id="el" />);
    layout('body, html');
    expect(scrollPane(document.getElementById('el'))).toBeNull();
  });
});

describe('scrollPort', () => {
  it("is the window's box when the page scrolls", () => {
    render(<div id="el" />);
    layout([]);
    expect(scrollPort(document.getElementById('el'))).toEqual({ top: 0, bottom: window.innerHeight });
  });

  it("is the box's own visible part, without its borders, when a box scrolls", () => {
    render(<div className="pane"><div id="el" /></div>);
    const pane = document.querySelector('.pane')!;
    layout('.pane', new Map([[pane, { top: 100, bottom: 500 }]]));
    // 4 px of borders: 2 above and 2 below.
    Object.defineProperties(pane, { offsetHeight: { value: 404 }, clientHeight: { value: 400 }, clientTop: { value: 2 } });
    expect(scrollPort(document.getElementById('el'))).toEqual({ top: 102, bottom: 498 });
  });
});

describe('scrolledDown', () => {
  it("is the page's scroll position on the page, and the box's in a box", () => {
    render(<div className="pane"><div id="el" /></div>);
    const pane = document.querySelector('.pane')!, el = document.getElementById('el')!;
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(120);
    layout([]);
    expect(scrolledDown(el)).toBe(120);
    layout('.pane');
    pane.scrollTop = 40;
    expect(scrolledDown(el)).toBe(40);
  });
});

function Probe({ measure }: { measure: () => void }) {
  useOnScroll(measure);
  return <div className="pane"><div className="content" /></div>;
}

describe('useOnScroll', () => {
  it('runs on a scroll of a nested box, which does not bubble, and on a resize', () => {
    const measure = vi.fn();
    const view = render(<Probe measure={measure} />);
    const content = view.container.querySelector('.content')!;
    act(() => { content.dispatchEvent(new Event('scroll')); });
    expect(measure).toHaveBeenCalledTimes(1);
    act(() => { fireEvent(window, new Event('resize')); });
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it('runs nothing more once the view is gone', () => {
    const measure = vi.fn();
    const view = render(<Probe measure={measure} />);
    const content = view.container.querySelector('.content')!;
    view.unmount();
    act(() => { content.dispatchEvent(new Event('scroll')); fireEvent(window, new Event('resize')); });
    expect(measure).not.toHaveBeenCalled();
  });
});

// jsdom has no ResizeObserver: the test keeps what the observers would report and reports it itself.
function resizeObservers() {
  const report: Array<() => void> = [];
  const watched = new Set<Element>();
  let disconnected = 0;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly changed: () => void) { report.push(() => this.changed()); }
    observe(el: Element) { watched.add(el); }
    disconnect() { disconnected += 1; }
  });
  return { report: () => report.forEach(fire => fire()), watched, disconnected: () => disconnected };
}

function EndProbe({ atEnd, keep, extra }: { atEnd: RefObject<boolean>; keep: () => void; extra: boolean }) {
  const target = useRef<HTMLDivElement>(null);
  useStayAtPaneEnd(target, atEnd, keep);
  return <div className="pane"><div ref={target} className="target" />{extra && <div className="extra" />}</div>;
}

describe('useStayAtPaneEnd', () => {
  it('does nothing on a page that scrolls itself', () => {
    const observers = resizeObservers();
    layout([]);
    const keep = vi.fn();
    render(<EndProbe atEnd={{ current: true }} keep={keep} extra={false} />);
    act(() => { fireEvent(window, new Event('resize')); observers.report(); });
    expect(observers.watched.size).toBe(0);
    expect(keep).not.toHaveBeenCalled();
  });

  it('keeps the end while the box or anything in it changes size, as long as the person is there', () => {
    const observers = resizeObservers();
    layout('.pane');
    const keep = vi.fn();
    const atEnd = { current: true };
    const view = render(<EndProbe atEnd={atEnd} keep={keep} extra={false} />);
    expect(observers.watched).toEqual(new Set([view.container.querySelector('.pane'), view.container.querySelector('.target')]));
    act(() => { observers.report(); });
    expect(keep).toHaveBeenCalledTimes(1);
    // The person has scrolled away from the end: a change there no longer moves anything.
    atEnd.current = false;
    act(() => { observers.report(); });
    expect(keep).toHaveBeenCalledTimes(1);
  });

  it('watches a box that appears later, and stops watching when the page scrolls itself again', async () => {
    const observers = resizeObservers();
    layout('.pane');
    const keep = vi.fn();
    const atEnd = { current: true };
    const view = render(<EndProbe atEnd={atEnd} keep={keep} extra={false} />);
    view.rerender(<EndProbe atEnd={atEnd} keep={keep} extra />);
    await waitFor(() => expect(observers.watched.has(view.container.querySelector('.extra')!)).toBe(true));
    const disconnected = observers.disconnected();
    // The window got narrower: the page scrolls again, and the end is no longer kept.
    layout([]);
    act(() => { fireEvent(window, new Event('resize')); });
    expect(observers.disconnected()).toBe(disconnected + 1);
  });
});
