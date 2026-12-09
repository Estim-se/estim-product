import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ThreadV2 } from '@/components/estim/v2/inbox-v2';
import { WorkspaceContext } from '@/components/estim/workspace-context';
import { demoThread, history } from './helpers/lazy-history';

vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: {} }, actions: {} }) }));
// The same parts are left out as in thread-v2-landing.test.tsx; the header is what is tested here.
vi.mock('@/components/estim/app-shell', () => ({ AppShell: () => null }));
vi.mock('@/components/estim/message', async () => {
  const React = await import('react');
  return { Message: () => React.createElement('div', { className: 'msg' }) };
});
vi.mock('@/components/estim/status-card', () => ({ StatusCard: () => null }));
vi.mock('@/components/estim/composer', () => ({ Composer: () => null }));
vi.mock('@/components/estim/context-panel', () => ({ ContextPanel: () => null, CustomerCard: () => null }));
vi.mock('@/components/estim/new-request', () => ({ NewRequest: () => null }));
vi.mock('@/components/estim/samtal-inbox', () => ({ SamtalCallPane: () => null, SamtalCallDetails: () => null, SamtalCallTasks: () => null }));
vi.mock('@/components/estim/samtal-inbox-data', () => ({ SAMTAL_ITEM: 'samtal:', pendingCallThreads: () => [], useSamtalCalls: () => [] }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** Widths in px of the header's parts; jsdom has no layout, so the test says how wide each part is. */
type Widths = { band: number; word: number; name: number; handle: number; actions: number };
const PHONE: Widths = { band: 458, word: 49, name: 84, handle: 36, actions: 190 };

/** Gives the header a layout: the arrow 21 px plus 8 px padding, 6 px between arrow and word, 12 px between columns. */
function layOut(widths: Widths) {
  const selectors: [string, keyof Widths][] = [
    ['.v2-ib-band', 'band'], ['.v2-ib-back-word', 'word'], ['.v2-ib-name > span.truncate', 'name'],
    ['.v2-ib-band-handle', 'handle'], ['.v2-ib-band-actions', 'actions'],
  ];
  const width = (el: Element) => { const hit = selectors.find(([s]) => el.matches(s)); return hit ? widths[hit[1]] : 0; };
  for (const prop of ['offsetWidth', 'clientWidth', 'scrollWidth'] as const)
    vi.spyOn(HTMLElement.prototype, prop, 'get').mockImplementation(function (this: HTMLElement) { return width(this); });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return { top: 5000, bottom: 5020, width: this.matches('.v2-ib-back svg') ? 21 : 0 } as DOMRect;
  });
  const real = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = real.call(window, el, pseudo);
    const set = (values: Record<string, string>) => { for (const [k, v] of Object.entries(values)) Object.defineProperty(style, k, { value: v, configurable: true }); };
    if (el.matches('.v2-ib-band')) set({ paddingLeft: '0px', paddingRight: '0px', columnGap: '12px' });
    if (el.matches('.v2-ib-back')) set({ paddingLeft: '0px', paddingRight: '8px', columnGap: '6px' });
    return style;
  });
}

async function openFolded(widths?: Widths) {
  vi.spyOn(window.Element.prototype, 'scrollIntoView').mockImplementation(() => {});
  if (widths) layOut(widths);
  else vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5020 } as DOMRect);
  const view = render(<WorkspaceContext.Provider value={history(true)}><ThreadV2 thread={demoThread()} onBack={() => {}} /></WorkspaceContext.Provider>);
  await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); });
  // Scrolled past the whole full header: it folds.
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(200);
  await act(async () => { fireEvent.scroll(document); });
  const band = view.container.querySelector('.v2-ib-band') as HTMLElement;
  expect(band).toHaveClass('v2-ib-band-compact');
  return { view, band };
}

describe('ThreadV2 folded header', () => {
  it('puts the name on the row of "Inkorg" and the actions while it fits there', async () => {
    const { band } = await openFolded(PHONE);
    expect(band).toHaveClass('v2-ib-band-one-row');
    expect(band).not.toHaveClass('v2-ib-band-arrow');
  });

  it('leaves out the word "Inkorg" when only the arrow makes the name fit, and keeps it as the button name', async () => {
    const { band, view } = await openFolded({ ...PHONE, name: 110 });
    expect(band).toHaveClass('v2-ib-band-one-row', 'v2-ib-band-arrow');
    expect(view.getByRole('button', { name: 'Inkorg' })).toBeInTheDocument();
  });

  it('gives the name a row of its own when it does not fit even after the arrow', async () => {
    const { band } = await openFolded({ ...PHONE, name: 200 });
    expect(band).not.toHaveClass('v2-ib-band-one-row');
    expect(band).not.toHaveClass('v2-ib-band-arrow');
  });

  it('keeps a row of its own for the name when nothing can be measured', async () => {
    const { band } = await openFolded();
    expect(band).not.toHaveClass('v2-ib-band-one-row');
  });

  it('measures again when the window is resized', async () => {
    const widths = { ...PHONE, name: 110 };
    const { band } = await openFolded(widths);
    expect(band).toHaveClass('v2-ib-band-arrow');
    widths.band = 600;
    await act(async () => { fireEvent(window, new Event('resize')); });
    expect(band).toHaveClass('v2-ib-band-one-row');
    expect(band).not.toHaveClass('v2-ib-band-arrow');
  });

  it('opens the whole header from the handle and folds it again', async () => {
    const { band, view } = await openFolded(PHONE);
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Visa hela rubriken' })); });
    expect(band).not.toHaveClass('v2-ib-band-compact');
    expect(band).not.toHaveClass('v2-ib-band-one-row');
    const handle = view.getByRole('button', { name: 'Minimera rubriken' });
    expect(handle).toHaveAttribute('aria-expanded', 'true');
    await act(async () => { fireEvent.click(handle); });
    expect(band).toHaveClass('v2-ib-band-compact');
  });
});

describe('folded header in v2.css', () => {
  // Read from disk: under Vitest a `?raw` CSS import is empty, and jsdom cannot parse v2.css (container queries).
  const css = readFileSync(resolve(__dirname, '../styles/v2.css'), 'utf8');
  /** The media query of the last @media block opened before the rule. */
  const mediaOf = (rule: RegExp) => {
    const at = css.search(rule);
    expect(at).toBeGreaterThan(-1);
    return css.slice(0, at).match(/@media ([^{]+)\{/g)?.at(-1);
  };

  it('shows the handle on desktop, between the title and the actions', () => {
    const handle = /\.v2-ib-band:has\(> \.v2-ib-band-handle\) > \.v2-ib-band-handle \{ display: flex;/;
    expect(mediaOf(handle)).toContain('(min-width: 1280px)');
    expect(css).toMatch(/\.v2-ib-band:has\(> \.v2-ib-band-handle\) \{ grid-template-columns: minmax\(0, 1fr\) auto auto; \}/);
    expect(css).toMatch(/\.v2-ib-band:has\(> \.v2-ib-band-handle\) > \.v2-ib-band-actions \{ grid-column: 3; \}/);
  });

  it('lets the job and channel follow the name on desktop and hides what wraps', () => {
    const title = /\.v2-ib-band-compact \.v2-ib-band-title \{[^}]*flex-wrap: wrap;[^}]*height: 28px; overflow: hidden;/;
    expect(mediaOf(title)).toContain('(min-width: 1280px)');
    expect(css).toMatch(/\.v2-ib-band-compact \.v2-ib-band-more \{ display: contents; \}/);
  });

  it('puts the name on one row and clips the word away on phones only', () => {
    const row = /\.v2-ib-band\.v2-ib-band-one-row \.v2-ib-band-title \{ grid-column: 2; grid-row: 1;/;
    const word = /\.v2-ib-band\.v2-ib-band-arrow \.v2-ib-back-word \{ width: 0;[^}]*overflow: hidden;/;
    expect(mediaOf(row)).toContain('(max-width: 1279px)');
    expect(mediaOf(word)).toContain('(max-width: 1279px)');
  });
});
