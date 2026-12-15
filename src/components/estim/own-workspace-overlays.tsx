import { useRouterState } from '@tanstack/react-router';
import { QuoteDrawer } from './quote-drawer';
import { CustomerView } from './customer-view';
import { isSupportPath } from '@/lib/support/support-path';

/**
 * The signed-in user's own quote drawer and customer view, mounted by the root layout on every route except the
 * support view (flag SUPPORT_MODE): there they belong to the admin's own company, so they are not mounted at all and
 * cannot show over another company's data. Read from the current location, so direct loads, links and browser
 * back/forward behave the same; their store state is untouched and shows again on any other route.
 */
export function OwnWorkspaceOverlays() {
  const pathname = useRouterState({ select: s => s.location.pathname });
  if (isSupportPath(pathname)) return null;
  return <><QuoteDrawer /><CustomerView /></>;
}
