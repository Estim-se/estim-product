import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { channelIcon } from '@/data/inbox';
import { historyQuotes } from '@/data/prototype-pages';
import { calc, kr } from '@/lib/quote';
import { hasQuote, quoteRows } from '@/lib/quotes-overview';
import { qStatus } from './context-panel';
import { Icon } from './icon';
import { QuotePdf } from './quote-pdf';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';

export function QuoteTable() {
  const { state, actions } = useEstim();
  const workspace=useWorkspace();
  const navigate=useNavigate();
  // Clicking a quote number opens its printable PDF preview.
  const [pdf,setPdf]=useState<string|null>(null);
  const pdfThread=state.threads.find(t=>t.id===pdf&&t.q);
  const rows = quoteRows(state.threads.filter(hasQuote), state.threads);
  return <div className="tablewrap fadein"><table className="otable"><thead><tr>{['Nr', 'Kund', 'Jobb', 'Kunden betalar', 'Status', 'Kanal', 'Senast', ''].map((h, i) => <th key={i} className={i === 3 ? 'r' : ''}>{h}</th>)}</tr></thead><tbody>
    {rows.map(({ thread: t, depth, addOnLabel, totals }) => { const s = qStatus(t); const indent = Math.min(depth, 3); return <tr className={`click${depth > 0 ? ' quote-addon-row' : ''}`} data-depth={depth > 0 ? depth : undefined} key={t.id}>
      <td style={depth > 0 ? { paddingLeft: `${14 + indent * 18}px` } : undefined}><a className="quote-row-link" href="#" onClick={e => { e.preventDefault(); setPdf(t.id); }}><b>#{t.q.nr}</b></a></td><td>{t.name}<div className="xs muted">{t.place}</div></td><td>{t.job}{addOnLabel && <div className="xs muted quote-addon-label">{addOnLabel}</div>}</td><td className="r b">{kr(totals ? totals.own : calc(t.q).betala)}{totals && totals.withAddOns !== totals.own && <div className="xs muted quote-total-sub">Totalt med tillägg: {kr(totals.withAddOns)}</div>}</td><td><span className={`chip ${s[1]}`}>{s[0]}</span></td><td><span className="chans">{t.chs.map(ch => <Icon key={ch} name={channelIcon(ch)} />)}</span></td><td className="muted">{t.events.at(-1)?.[0]}</td><td className="r quote-edit-cell"><Button variant="prototype" className="btn btn-ghost btn-xs" onClick={() => actions.openDrawer(t.id)}><Icon name="edit" />Redigera</Button><Button variant="prototype" className="btn btn-ghost btn-xs" onClick={() => { actions.select(t.id); void navigate({ to: '/inkorg' }); }}><Icon name="chatt" />Inkorg</Button></td>
    </tr>; })}
    {workspace.mode==='demo'&&historyQuotes.map(h => <tr key={h.nr}><td><b>{h.nr}</b></td><td>{h.name}</td><td>{h.job}</td><td className="r b">{kr(h.amount)}</td><td><span className={`chip ${h.chip}`}>{h.status}</span></td><td className="muted">–</td><td className="muted">Okt</td><td /></tr>)}
  </tbody></table>{pdfThread&&<QuotePdf thread={pdfThread} threads={state.threads} onClose={()=>setPdf(null)} />}</div>;
}