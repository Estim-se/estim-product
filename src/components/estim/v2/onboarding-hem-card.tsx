// Hem card for the owner while the onboarding is not applied (ONBOARDING_V2 + VITE_NEW_UI).
import { CUSTOMER_STEPS, doneCount, nextStepIndex } from '@/lib/onboarding-customer';
import { Btn, Progress } from './controls';
import { Card } from './layout';

const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

export function OnboardingHemCard({ steps: raw, onContinue, busy }: { steps: unknown; onContinue: () => void; busy?: boolean }) {
  const steps = rec(raw);
  const done = doneCount(steps), next = CUSTOMER_STEPS[nextStepIndex(steps)]!;
  return <Card className="v2-co-hem" aria-labelledby="hem-onboarding-heading">
    <div className="v2-co-hem-head"><h2 id="hem-onboarding-heading">Kom igång med estim</h2><span className="v2-co-muted">{done} av {CUSTOMER_STEPS.length} klart</span></div>
    <Progress done={done} total={CUSTOMER_STEPS.length} label={`${done} av ${CUSTOMER_STEPS.length} klart`} />
    <p className="v2-co-muted">Nästa: {next.next}. estim har förberett det mesta åt er.</p>
    <Btn variant="primary" className="v2-co-wide" disabled={busy} onClick={onContinue}>Fortsätt</Btn>
  </Card>;
}
