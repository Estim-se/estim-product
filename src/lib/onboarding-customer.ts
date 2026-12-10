// Customer onboarding wizard (ONBOARDING_V2 + VITE_NEW_UI): browser-safe step list and progress.
import type { StepKey } from './onboarding';

export type CustomerStepId = 'welcome' | 'company' | 'team' | 'prices' | 'documents' | 'channels' | 'ai' | 'review';
export interface CustomerStep { id: CustomerStepId; title: string; next: string; key?: StepKey }

export const CUSTOMER_STEPS: CustomerStep[] = [
  { id: 'welcome', title: 'Välkommen till estim', next: 'gå igenom vad estim har förberett' },
  { id: 'company', title: 'Företaget', next: 'kontrollera företagets uppgifter', key: 'company' },
  { id: 'team', title: 'Team', next: 'kontrollera vilka som är med', key: 'team' },
  { id: 'prices', title: 'Priser', next: 'kontrollera era priser', key: 'prices' },
  { id: 'documents', title: 'Dokument', next: 'kontrollera era dokument' },
  { id: 'channels', title: 'Kanaler', next: 'anslut e-post och WhatsApp' },
  { id: 'ai', title: 'Vad estim får göra', next: 'välj vad estim får göra', key: 'ai' },
  { id: 'review', title: 'Granska och godkänn', next: 'granska och godkänn' },
];

const confirmed = (steps: Record<string, unknown>, key: StepKey) => (steps[key] as { status?: string } | undefined)?.status === 'confirmed';

/** A step is done when the customer confirmed it; a step without saved values counts once a later step is confirmed. */
export function stepDone(index: number, steps: Record<string, unknown>): boolean {
  const step = CUSTOMER_STEPS[index];
  if (!step || step.id === 'review') return false;
  if (step.key) return confirmed(steps, step.key);
  return CUSTOMER_STEPS.slice(index + 1).some(s => s.key && confirmed(steps, s.key));
}

export function doneCount(steps: Record<string, unknown>): number {
  return CUSTOMER_STEPS.filter((_, i) => stepDone(i, steps)).length;
}

/** The first step not yet done (the review step when everything else is). */
export function nextStepIndex(steps: Record<string, unknown>): number {
  const i = CUSTOMER_STEPS.findIndex((_, j) => !stepDone(j, steps));
  return i < 0 ? CUSTOMER_STEPS.length - 1 : i;
}

/**
 * Where the wizard opens. Back from the mailbox login (?steg=channels) it opens on Kanaler, but only when every
 * step with saved values before it is confirmed; otherwise the ordinary next step, so nothing is skipped.
 */
export function startStepIndex(steps: Record<string, unknown>, requested?: CustomerStepId): number {
  const channels = CUSTOMER_STEPS.findIndex(s => s.id === 'channels');
  if (requested === 'channels' && CUSTOMER_STEPS.slice(0, channels).every(s => !s.key || confirmed(steps, s.key))) return channels;
  return nextStepIndex(steps);
}

export const customerOnboardingOpen = (status: string | undefined) => status === 'ready_for_customer' || status === 'in_progress';
