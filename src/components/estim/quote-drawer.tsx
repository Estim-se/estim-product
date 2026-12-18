import { QuoteJobName } from './quote-job-name';
import { Fragment, useEffect, useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { calc, kr, type Quote } from '@/lib/quote';
import { Icon } from './icon';
import { QuoteLineRow } from './quote-line-row';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { useThreadHistory } from './thread-history-hook';
import { useNewUi } from '@/lib/new-ui';
import { QuoteConversation } from './v2/quote-conversation';
import { replaceableFor } from '@/lib/price-choice';
import { PriceReplaceButton } from './price-choice-box';
import { useReplaceableLines } from './price-choice-hook';
import { refusalText, type QuoteSaveRefusal } from '@/lib/portal-choice';
import { caseTitle, noReplyInProgress, quoteTabs, replyElsewhere } from '@/lib/case-conversations';
import { useCaseConversation } from './case-conversation';

export function QuoteDrawer() {
  const { state, actions } = useEstim();
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  // PORTAL_CHOICE_VERSION: the checked save refused (a newer version, or the customer decided while this was edited).
  const [refusal, setRefusal] = useState<QuoteSaveRefusal | null>(null);
  const navigate = useNavigate();
  const workspace=useWorkspace(),real=workspace.mode==='real';
  const newUi = useNewUi(), v2 = newUi ? 'ui-v2 v2-drawer ' : '';
  const pathname = useRouterState({ select: s => s.location.pathname });
  const t = state.threads.find(t => t.id === state.drawer), q = t?.q;
  // CASES: the conversation's other quotes can be opened from the drawer; null without cases (today's drawer).
  const conv = useCaseConversation(t);
  // LAZY_INBOX: older quote versions and the conversation are read when the drawer opens.
  useThreadHistory(t?.id);
  // QUOTE_KEEP_EDITS: lines kept at the person's own price can be replaced with the price list's; none with the flag off.
  const replaceable = useReplaceableLines(real ? t?.id : undefined, t?.ch, opened0(state.drawer, q));
  // Snapshot of the quote when the drawer opened: decides between "Spara" (changed) and "Bifoga" (unchanged).
  const [opened, setOpened] = useState<{ id: string; json: string } | null>(null);
  const [shownVersion, setShownVersion] = useState<string | null>(null);
  // Outside Inkorg (new look), the conversation can open read-only beside the quote.
  const [convOpen, setConvOpen] = useState(false);
  useEffect(() => {
    setJustSaved(false);
    setConvOpen(false);
    setRefusal(null);
    if (!state.drawer) setOpened(null);
  }, [state.drawer]);
  if (t && q && opened?.id !== t.id) { setOpened({ id: t.id, json: JSON.stringify(q) }); setShownVersion(null); }
  if (!t || !q) return null;
  const dirty = opened?.id === t.id && opened.json !== JSON.stringify(q);
  const inInbox = pathname.startsWith('/inkorg');
  const quoteAtt = `Offert #${q.nr}`;
  const draft = state.drafts[t.id];
  const attached = Boolean(draft?.att.includes(quoteAtt));
  const savedClean = justSaved && !dirty;
  const tabs = quoteTabs(conv, t.id);
  // The conversation's one reply is written for another case: this quote is saved here but not attached there.
  const elsewhere = replyElsewhere(conv, t.id);
  // A reply was sent and no case has one in progress: attaching starts this case's own reply, written by the person.
  const startsReply = real && noReplyInProgress(conv, state.drafts);
  const hasDraft = startsReply || (Boolean(draft) && !elsewhere);
  const draftBusy = Boolean(real && draft?.busy);
  const draftSending = Boolean(real && draft?.sending);
  const save = (retry = false) => {
    if (real) {
      if (saving || draftBusy) return;
      setSaving(true);
      setRefusal(null);
      void (retry ? workspace.realStore.retryQuoteSave() : workspace.realStore.saveQuote()).then(refused => {
        // Only with PORTAL_CHOICE_VERSION: nothing was saved and the edits stay, so the person can reload and retry.
        if (refused) { setRefusal(refused); return; }
        setOpened(null);
        setJustSaved(true);
        actions.toast('Offerten är sparad');
      }).catch(() => actions.toast('Offerten kunde inte sparas. Försök igen.')).finally(() => setSaving(false));
    } else {
      setOpened(null);
      setJustSaved(true);
      actions.toast('Offerten är sparad');
    }
  };
  const statusOk = (attached && !dirty) || savedClean;
  const statusText = draftBusy && dirty
    ? (draftSending ? 'Svaret skickas…' : 'AI uppdaterar svarsutkastet…')
    : attached && !dirty
      ? (savedClean ? 'Sparad och bifogad i svaret' : 'Bifogad i svaret')
      : savedClean && hasDraft
        ? 'Sparad — bifoga till svaret?'
        : savedClean
          ? 'Offerten är sparad'
          : real
            ? 'Äldre versioner sparas'
            : hasDraft
              ? 'AI-svaret uppdateras med nya siffror'
              : 'Ändringen syns i kundens länk direkt';
  const primaryIsClose = (!dirty && hasDraft && attached) || (!dirty && !hasDraft && savedClean);
  const showSecondary = !inInbox || !primaryIsClose;
  const c = calc(q, true), c0 = calc(q, false), hasAdd = q.lines.some(l => l.opt);
  const canShowConv = newUi && !inInbox;
  return <><div className={`${v2}dr-ov`} onClick={actions.closeDrawer} />{canShowConv && convOpen && <QuoteConversation thread={t} onClose={() => setConvOpen(false)} />}<section className={`${v2}drawer`} role="dialog" aria-modal="true" aria-labelledby="quote-heading">
    <div className="dr-h"><div><div className="eyebrow">Offert #{q.nr}</div><h2 id="quote-heading" className="overlay-heading"><QuoteJobName thread={t} /> · {t.name}</h2><div className="small muted mt4">{real?'Priser exkl. moms. Varje ändring sparas som en ny version.':'Priser exkl. moms. AI:n räknar om svaret till kunden när du ändrar.'}</div></div><Button variant="prototype" className="xbtn" aria-label="Stäng offert" onClick={actions.closeDrawer}><Icon name="x" /></Button></div>
    {tabs.length > 0 && <nav className="quote-cases" aria-label="Offerter i konversationen">
      <div className="quote-cases-row">{tabs.map(tab => <button key={tab.id} type="button" className={`quote-case${tab.current ? ' on' : ''}`} aria-current={tab.current ? 'true' : undefined} disabled={!tab.current && (dirty || saving || draftBusy)}
        onClick={() => { if (tab.current) return; actions.closeDrawer(); actions.openDrawer(tab.id); }}>{tab.label}</button>)}</div>
      {dirty && <p className="quote-cases-note">Spara ändringarna för att byta offert.</p>}
      {elsewhere && !startsReply && <p className="quote-cases-note">Svaret i inkorgen gäller {caseTitle(elsewhere)}. Den här offerten kan sparas men inte bifogas där.</p>}
    </nav>}
    {newUi && <div className="v2-drawer-total" role="status">Kunden betalar <b>{kr(calc(q).betala)}</b> inkl. moms efter ROT</div>}
    <div className="dr-b">{refusal && <div className="flag" role="alert"><Icon name="warn" /><span>{refusalText(refusal)} Dina ändringar finns kvar. Stäng utan att spara för att se den senaste versionen, eller spara dina ändringar ovanpå den. <Button variant="prototype" className="btn btn-ghost btn-xs" disabled={saving || draftBusy} onClick={() => save(true)}>Ladda om och spara mina ändringar</Button></span></div>}<div className="lrow h"><span>Rad</span><span>Antal</span><span className="line-price">À-pris</span><span>ROT</span><span /></div>
      {q.lines.map((l, i) => { if (l.opt) return null; const row = replaceableFor(l, replaceable); return <Fragment key={`${i}-${q.lines.length}`}><QuoteLineRow line={l} index={i} />{row && <PriceReplaceButton threadId={t.id} row={row} disabled={dirty || saving || draftBusy} why={dirty ? 'Spara offerten först' : undefined} onDone={() => setOpened(null)} />}</Fragment>; })}
      <div className="quote-add-row mt8"><Button variant="prototype" className="btn btn-ghost btn-xs" onClick={() => actions.addL()}><Icon name="plus" />Rad</Button>{real&&<select aria-label="Lägg till arbetsmoment" className="input quote-moment-select" value="" onChange={e=>workspace.realStore.addMoment(e.target.value)}><option value="">Välj moment</option>{workspace.data?.moments.filter(m=>m.active).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select>}</div>
      <div className="addbox"><div className="row between"><b className="small">Tillval kunden kan bocka i</b><Button variant="prototype" className="btn btn-ghost btn-xs" onClick={() => actions.addL(true)}><Icon name="plus" />Tillval</Button></div>{hasAdd ? q.lines.map((l, i) => l.opt && <QuoteLineRow key={`${i}-${q.lines.length}`} line={l} index={i} />) : <div className="xs muted mt8">Inga tillval. Lägg till t.ex. golvvärme eller extra uttag.</div>}</div>
      <div className="grid2 mt16"><div className="field"><label>Ägare som delar ROT</label><div className="quote-stepper"><Button variant="prototype" className="btn btn-ghost btn-xs" aria-label="Färre ägare" disabled={q.owners <= 1} onClick={() => actions.setOwners(q.owners - 1)}>−</Button><span className="quote-stepper-n" aria-live="polite" aria-label={`${q.owners} ${q.owners === 1 ? 'ägare' : 'ägare'}`}>{q.owners}</span><Button variant="prototype" className="btn btn-ghost btn-xs" aria-label="Fler ägare" disabled={q.owners >= 2} onClick={() => actions.setOwners(q.owners + 1)}>+</Button></div></div><div className="field"><label>Prisform</label><div className="seg"><Button variant="prototype" className={q.prisform === 'fast' ? 'on' : ''} aria-pressed={q.prisform === 'fast'} onClick={() => actions.setPriceForm('fast')}>Slutgiltigt pris</Button><Button variant="prototype" className={q.prisform !== 'fast' ? 'on' : ''} aria-pressed={q.prisform !== 'fast'} onClick={() => actions.setPriceForm('ungefar')}>Prisuppskattning</Button></div></div></div>
      {q.prisform !== 'fast' && <div className="flag mt8"><Icon name="info" /><span>Prisuppskattning (ej slutgiltig). Enligt konsumenttjänstlagen får ett ungefärligt pris överskridas med högst 15 %.</span></div>}
      <div className="card mt16 mini-q"><div className="r"><span>Kunden betalar utan tillval</span><span>{kr(c0.betala)}</span></div>{hasAdd && <div className="r"><span>Med tillval</span><span>{kr(c.betala)}</span></div>}<div className="r av"><span>ROT-avdrag {hasAdd ? 'med tillval' : ''}</span><span>−{kr(c.av)}</span></div><div className="xs muted mt8">ROT: 30 % av arbetet inkl. moms, max 50 000 kr per ägare och år.</div></div>
      {real&&<section className="mt16"><h3>Versionshistorik</h3>{workspace.data?.quotes.filter(v=>v.thread_id===t.id).map(v=><div key={v.id} className="quote-version-card small mt8"><button type="button" className="quote-version-btn" aria-expanded={shownVersion===v.id} onClick={()=>setShownVersion(x=>x===v.id?null:v.id)}><span>Version {v.version}</span><span className="quote-version-meta"><span>{new Date(v.created_at).toLocaleString('sv-SE')}</span><span className={`quote-version-chev${shownVersion===v.id?' open':''}`} aria-hidden="true"><Icon name="chev" /></span></span></button>{shownVersion===v.id&&<VersionView lines={(v.lines??[]) as Quote['lines']} owners={v.owners} />}</div>)}</section>}
    </div><div className="dr-f"><span className={`dr-f-status small muted${statusOk && !(draftBusy && dirty) ? ' ok' : ''}`}>{draftBusy && dirty ? <span className="spin" aria-hidden="true" /> : statusOk ? <Icon name="check" /> : null}<span>{statusText}</span></span><div className="row dr-f-actions">{canShowConv && <Button variant="prototype" className="btn btn-ghost" aria-pressed={convOpen} onClick={() => setConvOpen(o => !o)}><Icon name="chatt" />{convOpen ? 'Dölj konversation' : 'Konversation'}</Button>}{showSecondary && (inInbox ? <Button variant="prototype" className="btn btn-ghost" disabled={saving} onClick={actions.closeDrawer}><Icon name="x" />Stäng</Button> : <Button variant="prototype" className="btn btn-ghost" disabled={saving} onClick={() => { const id = t.id; actions.closeDrawer(); actions.select(id); void navigate({ to: '/inkorg' }); }}><Icon name="inbox" />Inkorgen</Button>)}{!dirty && hasDraft ? (attached ? <Button variant="prototype" className="btn btn-primary" onClick={actions.closeDrawer}><Icon name="x" />Stäng</Button> : <Button variant="prototype" className={`btn btn-primary${savedClean ? ' confirm-send armed' : ''}`} disabled={saving || draftSending} onClick={() => { if (startsReply) { if (draft) actions.editDraft(t.id, draft.text); else actions.startDraft(t.id, t.ch, ''); } actions.addAtt(t.id, quoteAtt); actions.closeDrawer(); actions.toast(`${quoteAtt} bifogad till utkastet`); }}><Icon name="plus" />Bifoga</Button>) : savedClean ? <Button variant="prototype" className="btn btn-primary" onClick={actions.closeDrawer}><Icon name="x" />Stäng</Button> : <Button variant="prototype" className="btn btn-primary" disabled={saving || draftBusy} onClick={() => save()}><Icon name="check" />{saving ? 'Sparar…' : 'Spara'}</Button>}</div></div>
  </section></>;
}

/** Changes when the open quote's lines change, so the saved interpretation is read again after a new version. */
function opened0(drawer: string | null | undefined, q: Quote | null | undefined): string {
  return drawer && q ? `${q.nr}:${q.lines.map(l => `${l.t}|${l.q}|${l.p}`).join(';')}` : '';
}

/** Read-only view of a saved quote version. */
function VersionView({ lines, owners }: { lines: Quote['lines']; owners: number }) {
  const c = calc({ nr: '', owners, addOn: false, prisform: 'fast', lines }, false);
  return <div className="card mt8 mini-q">{lines.filter(l => !l.opt).map((l, i) => <div key={i} className="r"><span>{l.t} · {l.q} {l.u}</span><span>{kr(l.q * l.p)}</span></div>)}<div className="r"><span>Kunden betalar</span><span>{kr(c.betala)}</span></div></div>;
}
