// Admin Support Mode in the customer's own workspace (flags SUPPORT_MODE, SUPPORT_ADMIN, SUPPORT_INTEGRATIONS).
// While a platform admin has a company open, the pages under the root layout are the customer's own pages: this
// provider replaces the workspace they read (WorkspaceContext) with that company's, read through the support gateway,
// and gives them a store of their own whose saves go to the audited support functions or are refused
// (src/lib/support/support-store.ts). The admin's own workspace provider stays mounted above and is paused; its data
// never reaches a page here, and the guard in src/lib/support/support-session.ts refuses every request that is not
// the gateway's, so no page can read or change the admin's own company meanwhile.
//
// The admin stays signed in as themselves and is never a member of the customer: the workspace says role
// 'användare', so the pages' own owner-only locks apply, and nothing is sent, approved or handed to the AI.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import * as gateway from '@/lib/support/support.functions';
import { allowSupportFunctions, endSupport, supportCompany } from '@/lib/support/support-session';
import { SUPPORT_CHECK_MS, SUPPORT_REFRESH_MS, supportDenyCode, supportErrorText, type SupportDenyCode } from '@/lib/support/support-rules';
import {
  SUPPORT_NOT_OFFERED_TEXT,
  SUPPORT_NO_SEND_TEXT,
  planSupportMutation,
} from '@/lib/support/support-store';
import { supportPageOpen } from '@/lib/support/support-path';
import { createRealStore } from '@/lib/real-store';
import { parseMutation, type RealMutation } from '@/lib/real.schemas';
import type { WorkspaceData } from '@/lib/real.functions';
import { WorkspaceContext, useWorkspace, type Workspace } from '../workspace-context';
import { Btn } from '../v2/controls';
import { Loading, StatePage, V2Scope } from '../v2/scope';

// The only server functions a page may call in support mode (the guard refuses every other one).
allowSupportFunctions(Object.values(gateway));

/** Refusals that end the visit: the data is dropped and the view closes until the admin opens it again. */
const CLOSING: ReadonlySet<SupportDenyCode> = new Set(['flag_off', 'not_admin', 'session', 'no_company', 'inactive', 'audit_unavailable', 'no_session']);

export function SupportBanner({ companyName, editable, exiting, onExit }: { companyName: string; editable: boolean; exiting: boolean; onExit: () => void }) {
  return <div className="ui-v2 support-banner" role="status" aria-live="polite">
    <span className="support-banner-text"><span className="support-banner-mode"><strong>Supportläge</strong> · </span>{companyName || 'Företag'}<span className="support-banner-about"> · {editable
      ? 'Ändringar du sparar gäller direkt hos kunden och loggas. Inget skickas till kunder.'
      : 'Endast läsning. Inget du gör här ändrar eller skickar något.'}</span></span>
    <span className="support-banner-actions">
      <Link to="/supportverktyg" className="support-banner-link">Diagnostik</Link>
      <Btn variant="light" onClick={onExit} disabled={exiting}>{exiting ? 'Avslutar…' : 'Avsluta supportläge'}</Btn>
    </span>
  </div>;
}

export function SupportWorkspaceProvider({ companyId, children }: { companyId: string; children: ReactNode }) {
  const own = useWorkspace();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: s => s.location.pathname });
  const read = useServerFn(gateway.loadSupportCustomer);
  const check = useServerFn(gateway.checkSupportAccess);
  const end = useServerFn(gateway.endSupportSession);
  const saveCompany = useServerFn(gateway.supportSaveCompany);
  const saveMoment = useServerFn(gateway.supportSaveMoment);

  const [store] = useState(createRealStore);
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [caps, setCaps] = useState({ changes: false, channels: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [closed, setClosed] = useState<unknown>(null);
  const [exiting, setExiting] = useState(false);
  const dataRef = useRef<WorkspaceData | null>(null);
  const capsRef = useRef(caps);
  const fingerprint = useRef('');
  const opened = useRef(false);
  const live = useRef(true);
  const closedRef = useRef(false);

  // A closed view keeps nothing: the store and every cached answer are dropped, and support mode stays on (the guard
  // with it) until the admin leaves, so the admin's own company is not shown in its place unasked.
  const close = useCallback((cause: unknown) => {
    if (closedRef.current) return;
    closedRef.current = true;
    dataRef.current = null;
    fingerprint.current = '';
    store.clear();
    setData(null);
    setClosed(cause);
    void queryClient.cancelQueries().then(() => queryClient.clear());
  }, [store, queryClient]);

  const load = useCallback(async () => {
    const next = await read({ data: { companyId, refresh: opened.current } });
    opened.current = true;
    if (!live.current || closedRef.current || supportCompany() !== companyId) return undefined;
    dataRef.current = next.workspace;
    capsRef.current = { changes: next.changes, channels: next.channels };
    const print = JSON.stringify(next);
    if (print !== fingerprint.current) {
      fingerprint.current = print;
      setData(next.workspace);
      setCaps(capsRef.current);
    }
    setError('');
    // Also when nothing changed: time-derived conversation state (the WhatsApp 24-hour window) is recomputed.
    store.hydrate(next.workspace);
    return next.workspace;
  }, [read, companyId, store]);

  /** A refusal that ends the visit closes the view; any other failure is the caller's to show. */
  const refused = useCallback((cause: unknown) => {
    const code = supportDenyCode(cause);
    if (code && CLOSING.has(code)) close(cause);
  }, [close]);

  // Pages reload through this (after a save, "Försök igen"): a failure is thrown to them, as the customer's read is.
  const refresh = useCallback(async () => {
    try { return await load(); } catch (cause) { refused(cause); throw cause; }
  }, [load, refused]);

  // First read (records 'open'). The entry route has already dropped every cached answer of the admin's own company.
  const started = useRef(false);
  useEffect(() => {
    live.current = true;
    if (!started.current) {
      started.current = true;
      void load()
        .catch((cause: unknown) => { if (supportDenyCode(cause)) close(cause); else if (live.current) setError('Kunde inte läsa företaget. Försök igen.'); })
        .finally(() => { if (live.current) setLoading(false); });
    }
    return () => { live.current = false; };
  }, [load, close]);

  // The gate alone every SUPPORT_CHECK_MS (and on focus) and the data every SUPPORT_REFRESH_MS: a revoked session, a
  // removed admin role, the flag turned off or a deactivated company closes the view within seconds. Fails closed.
  useEffect(() => {
    if (loading || closed || exiting) return;
    const ask = () => { void check({ data: { companyId } }).catch(close); };
    const again = () => { void load().catch((cause: unknown) => { if (supportDenyCode(cause)) close(cause); }); };
    const checkTimer = setInterval(ask, SUPPORT_CHECK_MS), readTimer = setInterval(again, SUPPORT_REFRESH_MS);
    const onFocus = () => ask();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(checkTimer); clearInterval(readTimer); window.removeEventListener('focus', onFocus); };
  }, [loading, closed, exiting, check, load, close, companyId]);

  const mutate = useCallback(async (input: RealMutation) => {
    const plan = planSupportMutation(parseMutation(input), dataRef.current, capsRef.current.changes);
    if (plan.kind === 'nothing') return { id: null };
    if (plan.kind === 'refuse') { store.actions.toast(plan.message); throw new Error(plan.message); }
    try {
      if (plan.kind === 'company') { await saveCompany({ data: { companyId, changes: plan.changes } }); return { id: null }; }
      const saved = await saveMoment({ data: { companyId, momentId: plan.momentId, changes: plan.changes } });
      return { id: saved.id };
    } catch (cause) {
      const text = supportErrorText(cause);
      refused(cause);
      store.actions.toast(text);
      throw new Error(text);
    }
  }, [companyId, saveCompany, saveMoment, store, refused]);

  // No dependency list, as in the workspace provider: store.clear() drops the connection and the next render restores it.
  useEffect(() => {
    if (closedRef.current) return;
    const never = () => Promise.reject(new Error(SUPPORT_NOT_OFFERED_TEXT));
    store.connect(mutate, async () => { await refresh(); });
    store.connectAi({ interpret: never, write: never });
    store.connectDelivery(async () => ({ sent: false, error: SUPPORT_NO_SEND_TEXT }));
    store.connectDraftHold(never);
  });

  const exit = useCallback(async () => {
    setExiting(true);
    closedRef.current = true;
    try { await end({ data: { companyId } }); } catch { /* the data is dropped either way */ }
    store.clear();
    await queryClient.cancelQueries();
    queryClient.clear();
    await navigate({ to: '/admin', search: { foretag: companyId } });
    endSupport();
    void own.refresh().catch(() => {});
  }, [end, companyId, store, queryClient, navigate, own]);

  // Signed out (here or in another tab): support mode ends with the session.
  useEffect(() => {
    if (own.loading || own.signedIn) return;
    store.clear();
    endSupport();
  }, [own.loading, own.signedIn, store]);

  const signOut = useCallback(async () => {
    try { await end({ data: { companyId } }); } catch { /* signing out ends it either way */ }
    store.clear();
    endSupport();
    await own.signOut();
  }, [end, companyId, store, own]);

  const companyName = data?.company?.name ?? '';
  // The browser tab names the customer, never the admin's own company (whose title the paused provider leaves alone).
  useEffect(() => {
    const previous = document.title;
    document.title = `Supportläge · ${companyName || 'Företag'} · estim`;
    return () => { document.title = previous; };
  }, [companyName, pathname]);
  const value = useMemo<Workspace>(() => ({
    mode: 'real',
    // The demo company is not part of a support visit.
    setMode: () => {},
    signedIn: true,
    loading,
    error,
    data,
    realStore: store,
    refresh,
    mutate,
    signOut,
    support: { companyId, companyName, changes: caps.changes, channels: caps.channels, refused, exit },
  }), [loading, error, data, store, refresh, mutate, signOut, companyId, companyName, caps, refused, exit]);

  const banner = <SupportBanner companyName={companyName} editable={caps.changes || caps.channels} exiting={exiting} onExit={() => void exit()} />;
  let body: ReactNode = children;
  if (exiting) body = <V2Scope standalone><StatePage><Loading label="Avslutar supportläget…" shape="page" className="mt24" /></StatePage></V2Scope>;
  else if (closed) body = <V2Scope standalone><StatePage card><div className="mt24" role="alert"><h1>Kundvyn är stängd</h1><p className="mt12">{supportErrorText(closed)}</p>{supportDenyCode(closed) === 'session' && <p className="muted small mt8">Logga in igen och öppna kundvyn från Administration.</p>}</div></StatePage></V2Scope>;
  else if (!supportPageOpen(pathname)) body = <V2Scope standalone><StatePage card><div className="mt24" role="alert"><h1>Sidan är inte tillgänglig i supportläget</h1><p className="mt12">Den här sidan gäller ditt eget företag. Avsluta supportläget för att öppna den.</p><p className="mt16"><Link to="/" className="v2-btn v2-btn-tonal">Till kundens startsida</Link></p></div></StatePage></V2Scope>;

  return <WorkspaceContext.Provider value={value}>
    <div className="support-frame" data-support-company={companyId}>{banner}{body}</div>
  </WorkspaceContext.Provider>;
}
