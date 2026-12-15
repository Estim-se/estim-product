// Admin Support Mode: the root layout mounts the signed-in user's own quote drawer and customer view on every route
// except the support view (/kundvy/...), where they would belong to the admin's own company. Driven by the current
// location, so direct loads, links and browser back/forward all behave the same. Synthetic; no network.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: fx.pathname } }),
}));
vi.mock('@/components/estim/quote-drawer', () => ({ QuoteDrawer: () => <section aria-label="Egen offert" /> }));
vi.mock('@/components/estim/customer-view', () => ({ CustomerView: () => <section aria-label="Egen kundvy" /> }));

import { OwnWorkspaceOverlays } from '@/components/estim/own-workspace-overlays';
import { isSupportPath } from '@/lib/support/support-path';

afterEach(() => { cleanup(); fx.pathname = '/'; });

const COMPANY = '00000000-0000-4000-8000-0000000000c1';
const shown = () => ({
  drawer: screen.queryByLabelText('Egen offert') !== null,
  customer: screen.queryByLabelText('Egen kundvy') !== null,
});

describe('own workspace overlays in the root layout', () => {
  it('knows the support route and nothing else', () => {
    for (const path of ['/kundvy', '/kundvy/', `/kundvy/${COMPANY}`]) expect(isSupportPath(path)).toBe(true);
    for (const path of ['/', '/inkorg', '/offerter', '/admin', '/kundvyer', '/kundvy-x', '/installningar/kundvy']) expect(isSupportPath(path)).toBe(false);
  });

  it('are not mounted over a support workspace (direct load)', () => {
    fx.pathname = `/kundvy/${COMPANY}`;
    render(<OwnWorkspaceOverlays />);
    expect(shown()).toEqual({ drawer: false, customer: false });
  });

  it('stay available on normal routes', () => {
    for (const path of ['/', '/inkorg', '/offerter', '/admin', '/installningar']) {
      fx.pathname = path;
      render(<OwnWorkspaceOverlays />);
      expect(shown(), path).toEqual({ drawer: true, customer: true });
      cleanup();
    }
  });

  it('follow navigation both ways (links and browser back/forward)', () => {
    fx.pathname = '/offerter';
    const view = render(<OwnWorkspaceOverlays />);
    expect(shown()).toEqual({ drawer: true, customer: true });
    fx.pathname = `/kundvy/${COMPANY}`;
    view.rerender(<OwnWorkspaceOverlays />);
    expect(shown()).toEqual({ drawer: false, customer: false });
    fx.pathname = '/offerter';
    view.rerender(<OwnWorkspaceOverlays />);
    expect(shown()).toEqual({ drawer: true, customer: true });
  });

  it('is how the root layout mounts them (no direct QuoteDrawer or CustomerView left there)', () => {
    const root = readFileSync(resolve(__dirname, '../routes/__root.tsx'), 'utf8');
    expect(root).toContain('<Outlet /><OwnWorkspaceOverlays /><Toast />');
    expect(root).not.toMatch(/<QuoteDrawer\b|<CustomerView\b/);
  });
});
