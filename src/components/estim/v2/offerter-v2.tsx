import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { calc, kr } from '@/lib/quote';
import { quoteUiStatus } from '@/lib/ui-status';
import { QUOTE_TABS, filterQuotes, quoteMetaFromData, quoteSummary, quoteTab, sentLabel, tabCounts, type QuoteTab } from '@/lib/quotes-overview';
import { useEstim } from '../store-provider';
import { useWorkspace } from '../workspace-provider';
import { NewRequest } from '../new-request';
import { Avatar, Btn, Card, EmptyState, Page, Pill } from './index';

const COLS_KEY = 'estim.offerter.cols';

export function OfferterV2() {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  const real = workspace.mode === 'real';
  const navigate = useNavigate();
  const [tab, setTab] = useState<QuoteTab>('utkast');
  const [newRequest, setNewRequest] = useState(false);
  const [cols, setCols] = useState<1 | 2 | 3 | null>(null);
  useEffect(() => { try { const v = Number(window.localStorage.getItem(COLS_KEY)); if (v === 1 || v === 2 || v === 3) setCols(v); } catch { /* ignore */ } }, []);
  const chooseCols = (n: 1 | 2 | 3) => { setCols(n); try { window.localStorage.setItem(COLS_KEY, String(n)); } catch { /* not stored on this device */ } };
  const meta = useMemo(() => (real ? quoteMetaFromData(workspace.data) : new Map()), [real, workspace.data]);
  const summary = quoteSummary(state.threads, meta);
  const counts = tabCounts(state.threads);
  const list = filterQuotes(state.threads, tab);
  const firstFollowUp = list.find(t => quoteTab(t) === 'skickade')?.id;

  const followUp = (id: string) => { actions.select(id); void navigate({ to: '/' }); };
  const newQuote = () => { if (real) setNewRequest(true); else { actions.simNew(); void navigate({ to: '/' }); } };

  return <Page title="Offerter" actions={<Btn variant="primary" className="v2-new-quote" icon="plus" onClick={newQuote}>Ny offert</Btn>}>
    <Card className="v2-quote-summary">
      <div><p className="v2-stat-label">Skickade, väntar på svar</p><p className="v2-stat">{kr(summary.openTotal)}</p><p className="v2-stat-sub">{summary.openCount} {summary.openCount === 1 ? 'offert' : 'offerter'}</p></div>
      <div><p className="v2-stat-label">Vunnet i {summary.month}</p><p className="v2-stat">{kr(summary.wonTotal)}</p><p className="v2-stat-sub">{summary.wonCount} {summary.wonCount === 1 ? 'offert' : 'offerter'}</p></div>
    </Card>
    <div className="v2-quote-toolbar">
      <div className="v2-tabs" role="tablist" aria-label="Visa offerter">
        {QUOTE_TABS.map(t => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="v2-tab" onClick={() => setTab(t.id)}>
          {t.label}{t.id !== 'alla' && <span> {counts[t.id]}</span>}
        </button>)}
      </div>
      {(() => { const cur = cols ?? 3; const next = (cur === 3 ? 1 : cur + 1) as 1 | 2 | 3; return <button type="button" className="v2-cols-btn" aria-label={`${cur} kort per rad, byt till ${next}`} title={`${cur} kort per rad`} onClick={() => chooseCols(next)}>
        <span className="v2-cols-icon">{Array.from({ length: cur }, (_, i) => <span key={i} />)}</span>
      </button>; })()}
    </div>
    {list.length === 0 ? <Card><EmptyState title="Inga offerter här" text="Offerter skapas från förfrågningar i Inkorgen." /></Card> :
      <div className="v2-grid v2-quote-grid" data-cols={cols ?? undefined}>{list.map(t => {
        const status = quoteUiStatus(t);
        const sent = quoteTab(t) !== 'utkast';
        return <article key={t.id} className="v2-card v2-quote-card" data-testid="quote-card" onClick={() => actions.openDrawer(t.id)}>
          <div className="v2-quote-top">
            <Avatar name={t.name || t.job} />
            <div className="min-w-0"><h3 className="v2-quote-job">{t.job}</h3><p className="v2-quote-who">{[t.name, t.place].filter(Boolean).join(', ')}</p></div>
            <p className="v2-quote-total">{kr(calc(t.q).betala)}</p>
          </div>
          <div className="v2-quote-meta"><Pill tone={status.tone}>{status.label}</Pill><span>#{t.q.nr}{sent ? `, ${sentLabel(t, meta.get(t.id))}` : ''}</span></div>
          <div className="v2-quote-actions" onClick={e => e.stopPropagation()}>
            <Btn variant="tonal" onClick={() => actions.openDrawer(t.id)}>Öppna</Btn>
            {quoteTab(t) === 'skickade' && <Btn variant={t.id === firstFollowUp ? 'primary' : 'tonal'} onClick={() => followUp(t.id)}>Följ upp</Btn>}
          </div>
        </article>;
      })}</div>}
    {real && newRequest && <NewRequest onClose={() => setNewRequest(false)} />}
  </Page>;
}
