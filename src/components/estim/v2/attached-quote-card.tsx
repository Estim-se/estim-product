import { calc, kr, type Quote } from '@/lib/quote';
import { Icon } from '../icon';

/** Compact card for an attached quote draft (shared by Hem review and v2 Composer). Without onRemove it is read-only:
 * it still opens the quote, but has no remove button (Hem's review; changes happen in Redigera). */
export function AttachedQuoteCard({
  label,
  quote,
  inComposer = false,
  disabled = false,
  onOpen,
  onRemove,
}: {
  label: string;
  quote: Quote;
  inComposer?: boolean;
  disabled?: boolean;
  onOpen: () => void;
  onRemove?: () => void;
}) {
  const totals = calc(quote);
  const priceNote = totals.av > 0 ? 'efter ROT' : 'inkl. moms';
  return (
    <div className={`v2-quote-att${inComposer ? ' v2-quote-att-in-composer' : ''}${onRemove ? '' : ' v2-quote-att-readonly'}`}>
      <button type="button" className="v2-quote-att-open" onClick={onOpen}>
        <span className="v2-quote-att-icon" aria-hidden="true"><Icon name="offert" /></span>
        <span className="v2-quote-att-meta">
          <span className="v2-quote-att-title">{label}</span>
          <span className="v2-quote-att-sub">Bifogas med svaret</span>
        </span>
        <span className="v2-quote-att-price">
          <span className="v2-quote-att-amt">{kr(totals.betala)}</span>
          <span className="v2-quote-att-note">{priceNote}</span>
        </span>
        <span className="v2-quote-att-chev" aria-hidden="true"><Icon name="chev" /></span>
      </button>
      {onRemove && <>
        <span className="v2-quote-att-sep" aria-hidden="true" />
        <button type="button" className="v2-hem-review-att-del" title="Ta bort" aria-label={`Ta bort ${label}`} disabled={disabled} onClick={onRemove}>
          <Icon name="x" />
        </button>
      </>}
    </div>
  );
}
