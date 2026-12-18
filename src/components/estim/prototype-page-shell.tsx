import type { ReactNode } from 'react';
import { waitingForPerson } from '@/lib/hem';
import { AppShell } from './app-shell';
import { useEstim } from './store-provider';

export function PrototypePageShell({ children }: { children: ReactNode }) {
  const { state, actions } = useEstim();
  return <AppShell waiting={waitingForPerson(state.threads, state.drafts).length} onReset={actions.reset}>{children}</AppShell>;
}