import type { ReactNode } from 'react';
import type { CalculationSettings } from '@/lib/tender-calculation';
import { costSections, type TenderCost } from '@/lib/tender-review';
import { Card } from './layout';
import { Btn, Pill } from './controls';

export const kr = (v: number) => `${Math.round(v).toLocaleString('sv-SE')} kr`;

/** The Kalkyl card: total, section subtotals and how many posts are priced. Display only. */
export function TenderCalcCard({ cost, settings, onOpen, empty }: { cost: TenderCost | null; settings: CalculationSettings | undefined; onOpen?: () => void; empty?: ReactNode }) {
  const counted = cost ? [...cost.rows, ...cost.proposals].filter(x => !x.option) : [];
  const priced = counted.filter(x => x.total !== null).length;
  const sections = cost && settings ? costSections(cost, settings) : [];
  const extra = cost ? cost.establishment + cost.contingency : 0;
  return <Card aria-labelledby="v2-calc" className="v2-calc">
    <div className="v2-calc-head"><h2 id="v2-calc" className="v2-card-title">Kalkyl</h2>{cost && <Pill tone={priced === counted.length ? 'ok' : 'warn'}>{priced} av {counted.length} prissatta</Pill>}</div>
    {cost ? <>
      <p className="v2-calc-total" data-testid="tender-detail-total">{kr(cost.total)}</p>
      <p className="v2-muted">exkl. moms, {Math.round(cost.total_hours).toLocaleString('sv-SE')} timmar</p>
      <div className="v2-tile v2-calc-rows">{sections.map(s => <div key={s.section}><span>{s.label}</span><b>{kr(s.total)}</b></div>)}{extra > 0 && <div><span>Etablering och oförutsett</span><b>{kr(extra)}</b></div>}</div>
      {onOpen && <Btn variant="tonal" className="w-full" onClick={onOpen}>Visa hela kalkylen</Btn>}
    </> : <>
      <p className="v2-calc-empty">Kalkylen är inte beräknad än</p>
      {empty}
    </>}
  </Card>;
}
