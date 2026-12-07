import { Link } from '@tanstack/react-router';
import { deadlineText } from '@/lib/tender-review';
import type { Tender } from '@/lib/tenders';
import { Progress } from './controls';
import { useTenderReview } from './tenders-v2';

// Anbud on Hem, loaded only when the server flag ANBUD_ENABLED is on and there are tenders to show, so Hem without
// Anbud downloads none of the tender code.

/** One tender with M4's five review steps; reads only, through the Anbud page's shared queries. */
export function HemTenderItem({ tender, company }: { tender: Tender; company: string | undefined }) {
  const r = useTenderReview(tender, company, true);
  const { done, total, next } = r.progress;
  return <Link to="/anbud" search={{ anbud: tender.id }} className="v2-tile v2-hem-tender">
    <span className="v2-hem-tender-head"><b className="truncate">{tender.name}</b>{r.deadline && <span className="v2-hem-muted shrink-0">{deadlineText(r.deadline.days)}</span>}</span>
    <Progress done={done} total={total} label={`${tender.name}: ${done} av ${total} steg`} />
    <span className="v2-hem-muted">{tender.status === 'analyzing' ? 'estim läser underlaget' : next ? `${done} av ${total} steg · Nästa: ${next.label}` : 'Klar att lämna'}</span>
  </Link>;
}
