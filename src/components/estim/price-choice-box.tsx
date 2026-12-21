import { useEffect, useState } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { Button } from '@/components/ui/button';
import {
  handPriceText, listPriceText, priceChoicePayload, priceChoiceReady, priceChoiceRows, priceSum,
  type PriceChoiceSums, type PriceUse,
} from '@/lib/price-choice';
import { Icon } from './icon';
import { useInterpretation } from './price-choice-hook';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';

/**
 * Price choice box (flag QUOTE_KEEP_EDITS): shown in place of the empty draft write-reply saved with "Välj pris: X",
 * when a person priced X by hand in the quote and the price list now has X too. The person picks one price per item;
 * the choice is kept for the conversation, the quote is saved as a new version and the reply is written. Nothing is sent.
 */
export function PriceChoiceBox({ threadId, names, busy, compact = false, overPerson = false }: { threadId: string; names: string[]; busy: boolean; compact?: boolean; /** IP-H: above a person's kept text: the quote is updated, no reply written. */ overPerson?: boolean }) {
  const workspace = useWorkspace();
  const namesKey = names.join('\u0000');
  const interpretation = useInterpretation(threadId, true, namesKey);
  const rows = priceChoiceRows(names, interpretation.value);
  const [picks, setPicks] = useState<Record<string, PriceUse | undefined>>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setPicks({}); setError(''); }, [threadId, namesKey]);
  const locked = busy || saving;

  async function save() {
    if (locked || !priceChoiceReady(rows, picks)) return;
    setSaving(true); setError('');
    try {
      await workspace.realStore.resolvePriceChoice(threadId, priceChoicePayload(rows, picks));
    } catch {
      setError('Kunde inte använda valet. Försök igen.');
    } finally { setSaving(false); }
  }

  return <form className={`price-gap price-choice${compact ? ' price-gap-compact' : ''}`} aria-label="Välj pris" aria-busy={locked} onSubmit={e => { e.preventDefault(); void save(); }}>
    <div className="price-gap-head"><Icon name="warn" /><span><b>Välj vilket pris som ska gälla</b><span className="xs muted">Du har satt ett eget pris i offerten och arbetet finns nu också i prislistan. Valet gäller resten av den här konversationen.</span></span></div>
    {rows.map(r => <fieldset key={r.name} className="price-choice-row" disabled={locked}>
      <legend>{r.name}</legend>
      <div className="price-choice-options" role="radiogroup" aria-label={`Pris för ${r.name}`}>
        <PriceOption name={r.name} use="hand" title="Ditt pris" detail={handPriceText(r)} sum={r.hand.sum} picked={picks[r.name]} onPick={use => setPicks(p => ({ ...p, [r.name]: use }))} />
        <PriceOption name={r.name} use="list" title="Prislistan" detail={listPriceText(r)} sum={r.list.sum} picked={picks[r.name]} onPick={use => setPicks(p => ({ ...p, [r.name]: use }))} />
      </div>
    </fieldset>)}
    {!rows.length && <p className="small muted price-choice-wait" role="status">{interpretation.failed ? 'Priserna kunde inte läsas. Ladda om sidan och försök igen.' : 'Hämtar priserna…'}</p>}
    {overPerson && <p className="xs muted price-gap-keeps" role="note">Din text ändras inte.</p>}
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
    <div className="price-gap-foot">
      <Button variant="prototype" type="submit" className="btn btn-primary btn-sm" disabled={locked || !priceChoiceReady(rows, picks)}>{locked ? (overPerson ? 'Uppdaterar offerten…' : 'Uppdaterar offerten och skriver svar…') : 'Godkänn val'}</Button>
      {locked && <span className="spin" role="status" aria-label="Arbetar" />}
    </div>
    <p className="xs muted price-choice-note">Priser exkl. moms.</p>
  </form>;
}

function PriceOption({ name, use, title, detail, sum, picked, onPick }: { name: string; use: PriceUse; title: string; detail: string; sum: number; picked: PriceUse | undefined; onPick: (use: PriceUse) => void }) {
  return <label className={`price-choice-option${picked === use ? ' on' : ''}`}>
    <input type="radio" name={`price-choice-${name}`} checked={picked === use} onChange={() => onPick(use)} />
    <span className="price-choice-text"><b>{title}</b><span className="xs muted">{detail}</span></span>
    <b className="price-choice-sum">{priceSum(sum)}</b>
  </label>;
}

/**
 * "Ersätt" on a quote line kept at the person's own price: after a confirmation that names the item and both prices,
 * the price list's price replaces it for the rest of the conversation. The reply draft is rewritten only when no
 * person wrote or changed it.
 */
export function PriceReplaceButton({ threadId, row, disabled, why, onDone }: { threadId: string; row: PriceChoiceSums; disabled: boolean; why?: string | undefined; onDone: () => void }) {
  const workspace = useWorkspace();
  const { actions } = useEstim();
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const full = 'Ersätt med prislistans pris';
  const replace = () => {
    if (working) return;
    setWorking(true);
    void workspace.realStore.resolvePriceChoice(threadId, [{ name: row.name, use: 'list' }], true)
      .then(result => { onDone(); actions.toast(result === 'kept' ? 'Offerten är uppdaterad. Ditt svarsutkast är kvar som det var.' : 'Offerten och svarsutkastet är uppdaterade.'); })
      .catch(() => actions.toast('Priset kunde inte ersättas. Försök igen.'))
      .finally(() => setWorking(false));
  };
  return <AlertDialog.Root open={open} onOpenChange={setOpen}>
    <div className="price-replace"><span className="xs muted">Ditt pris gäller för {row.name}.</span>
      <AlertDialog.Trigger asChild><Button variant="prototype" className="btn btn-ghost btn-xs" title={why ?? full} aria-label={`${full}: ${row.name}`} disabled={disabled || working}><Icon name="swap" />{working ? 'Ersätter…' : 'Ersätt'}</Button></AlertDialog.Trigger>
    </div>
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="ov confirm-overlay" />
      <AlertDialog.Content className="md confirm-modal">
        <div className="md-h"><AlertDialog.Title className="overlay-heading">Ersätt priset för {row.name}?</AlertDialog.Title></div>
        <div className="md-b"><AlertDialog.Description asChild><div className="small price-replace-body">
          <div className="price-replace-line"><span>Ditt pris</span><b>{priceSum(row.hand.sum)}</b></div>
          <div className="xs muted">{handPriceText(row)}</div>
          <div className="price-replace-line"><span>Prislistans pris</span><b>{priceSum(row.list.sum)}</b></div>
          <div className="xs muted">{listPriceText(row)}</div>
          <p className="muted">Priser exkl. moms. Offerten sparas som en ny version. Svarsutkastet skrivs om, om du inte har ändrat det själv.</p>
        </div></AlertDialog.Description></div>
        <div className="md-f confirm-actions">
          <AlertDialog.Cancel asChild><Button variant="prototype" className="btn btn-ghost btn-sm">Avbryt</Button></AlertDialog.Cancel>
          <AlertDialog.Action asChild><Button variant="prototype" className="btn btn-primary btn-sm" onClick={replace}><Icon name="swap" />Ersätt</Button></AlertDialog.Action>
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
}
