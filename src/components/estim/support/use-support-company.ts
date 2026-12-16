// Admin Support Mode in the customer's own workspace: the company this tab has open in support mode (null on the
// server and outside support mode). Kept apart from the gateway so the workspace provider imports nothing else.
import { useSyncExternalStore } from 'react';
import { subscribeSupport, supportCompany } from '@/lib/support/support-session';

const none = () => null;
export function useSupportCompany(): string | null {
  return useSyncExternalStore(subscribeSupport, supportCompany, none);
}
