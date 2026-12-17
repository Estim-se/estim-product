// Public customer quote portal (/offert/$token, M3, flag QUOTE_PORTAL, off by default).
// Shows locked quote snapshot, interactive add-ons & 1/2 ROT owners (no personnummer),
// PDF download, prior sent versions history, and approve / proceed / decline actions.
import { useEffect, useRef, useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { kr } from '@/lib/quote';
import { addOnQuoteLabel } from '@/lib/thread-cases';
import { decidePortalQuote, getPortalQuote } from '@/lib/quote-portal.functions';
import {
  computePortalTotals,
  hasOptionalLines,
  hasRotEligibleWork,
  PORTAL_TOKEN_RE,
  portalFirstName,
  type PortalDecision,
  type PortalQuoteView,
} from '@/lib/quote-portal';
import { Icon } from './icon';

function svDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' });
}

function svNum(n: number): string {
  return Math.round(n).toLocaleString('sv-SE').replace(/\u202F/g, '\u00a0');
}

function companyInitials(name: string): string {
  return (name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0] ?? '').join('') || 'E').toUpperCase();
}

const REASON_MESSAGES: Record<string, string> = {
  invalid: 'Länken är ogiltig eller finns inte längre.',
  superseded: 'Den här versionen har ersatts av en nyare version.',
  expired: 'Giltighetstiden för den här offerten har gått ut.',
  already_decided: 'Ett svar har redan registrerats för den här offerten.',
  name_required: 'Ange ditt namn för att skicka svaret.',
  estimate_not_bindable: 'En prisuppskattning kan bara godkännas för nästa steg.',
  disabled: 'Offertsidan är inte aktiverad.',
  withdrawn: 'Offerten har dragits in.',
};

export function QuotePortalPage({ token }: { token: string }) {
  const load = useServerFn(getPortalQuote);
  const decide = useServerFn(decidePortalQuote);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<PortalQuoteView | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  const [addOn, setAddOn] = useState(false);
  const [owners, setOwners] = useState<1 | 2>(1);
  const [name, setName] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [comment, setComment] = useState('');
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openHistoryId, setOpenHistoryId] = useState<string | null>(null);
  const thanks = useRef<HTMLElement>(null);

  useEffect(() => {
    let active = true;
    if (!PORTAL_TOKEN_RE.test(token)) {
      setUnavailable(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setUnavailable(false);
    void load({ data: { token } })
      .then((res) => {
        if (!active) return;
        if (!res.enabled || res.status !== 'ok' || !res.view) {
          setUnavailable(true);
          return;
        }
        setView(res.view);
        setAddOn(res.view.decided_choice?.addOn ?? res.view.add_on);
        setOwners(res.view.decided_choice?.owners ?? res.view.owners);
        setName(res.view.decided_name ?? res.view.customer.name ?? '');
      })
      .catch(() => {
        if (active) setUnavailable(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [load, token]);

  if (loading) {
    return (
      <main className="min-h-screen bg-[#F5F4EF] px-4 py-10 flex items-center justify-center">
        <div className="rounded-2xl border border-[#EBE9E4] bg-white px-8 py-10 text-center max-w-md w-full">
          <p className="text-sm text-[#7B7486]">Hämtar offert…</p>
        </div>
      </main>
    );
  }

  if (unavailable || !view) {
    return (
      <main className="min-h-screen bg-[#F5F4EF] px-4 py-10 flex items-center justify-center">
        <div className="rounded-2xl border border-[#EBE9E4] bg-white px-8 py-10 text-center max-w-md w-full">
          <h1 className="text-xl font-semibold text-[#2B2539]">Offerten kunde inte öppnas</h1>
          <p className="mt-2 text-sm text-[#7B7486]">
            Länken är ogiltig eller inte längre tillgänglig. Kontrollera länken i ditt mejl eller kontakta företaget direkt.
          </p>
        </div>
      </main>
    );
  }

  const estimate = view.prisform !== 'fast';
  const addOnLabel = addOnQuoteLabel(view.parent_quote_nr);
  const isOpen = view.status === 'open';
  const showAddOns = hasOptionalLines(view.lines);
  const showRotSwitch = hasRotEligibleWork(view.lines);
  const totals = computePortalTotals(view.lines, view.prisform, { addOn, owners });
  const standardLines = view.lines.filter((l) => !l.opt);
  const optionalLines = view.lines.filter((l) => l.opt);
  const pdfHref = `/api/public/quote-pdf?token=${encodeURIComponent(token)}`;

  const badge = (() => {
    if (view.status === 'accepted') return { text: 'Godkänd offert', cls: 'bg-[#E8F1EA] text-[#3C6E4A]' };
    if (view.status === 'proceeded') return { text: 'Godkänd för nästa steg', cls: 'bg-[#E8F1EA] text-[#3C6E4A]' };
    if (view.status === 'declined') return { text: 'Avböjd', cls: 'bg-[#F8ECE8] text-[#8A3A2E]' };
    if (view.status === 'withdrawn') return { text: 'Indragen', cls: 'bg-[#F3F2EF] text-[#7B7486]' };
    if (view.status === 'superseded') return { text: 'Ersatt av nyare version', cls: 'bg-[#F3F2EF] text-[#7B7486]' };
    if (view.status === 'expired') return { text: 'Utgången', cls: 'bg-[#F7EEDC] text-[#7A5A1E]' };
    return estimate
      ? { text: 'Prisuppskattning · Ej slutgiltig', cls: 'bg-[#F7EEDC] text-[#7A5A1E]' }
      : { text: 'Slutgiltig offert · Fast pris', cls: 'bg-[#E8F1EA] text-[#3C6E4A]' };
  })();

  async function handleDecision(decision: PortalDecision) {
    if (busy) return;
    setError('');
    const trimmedName = name.trim();
    if ((decision === 'accepted' || decision === 'proceeded') && !trimmedName) {
      setError('Ange ditt namn innan du skickar svaret.');
      return;
    }
    if (decision === 'accepted' && !confirmed) {
      setError('Bocka i bekräftelserutan för att godkänna offerten.');
      return;
    }
    setBusy(true);
    try {
      const res = await decide({
        data: {
          token,
          decision,
          name: trimmedName || null,
          addOn,
          owners,
          reason: decision === 'declined' ? declineReason.trim() || null : comment.trim() || null,
        },
      });
      if (!res.ok) {
        setError(REASON_MESSAGES[res.reason] ?? 'Svaret kunde inte sparas. Försök igen.');
        return;
      }
      setView(res.view);
      setDeclineOpen(false);
      if (res.view.thanks_in_place) requestAnimationFrame(() => thanks.current?.scrollIntoView({ block: 'nearest' }));
    } catch {
      setError('Något gick fel. Försök igen.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#F5F4EF] px-4 py-8 text-[#2B2539]">
      <div className="mx-auto max-w-2xl">
        <article className="rounded-2xl border border-[#EBE9E4] bg-white p-6 sm:p-9 shadow-xs">
          {/* Header */}
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EBE9E4] pb-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#2B2539] text-sm font-bold text-white">
                {companyInitials(view.company.name)}
              </div>
              <div>
                <div className="font-semibold text-[#2B2539]">{view.company.name}</div>
                <div className="text-xs text-[#7B7486]">
                  {estimate ? `Prisuppskattning #${view.quote_nr}` : `Offert #${view.quote_nr}`} · Version {view.quote_version}
                </div>
              </div>
            </div>
            <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-medium ${badge.cls}`}>
              {badge.text}
            </span>
          </header>

          {/* Status banners for non-open states */}
          {view.status === 'superseded' && (
            <div className="mt-5 rounded-xl bg-[#F3F2EF] p-4 text-sm text-[#4A4458]" role="status">
              <b>Ersatt av nyare version.</b> Den här versionen kan inte längre godkännas, men du kan läsa den och ladda ner PDF:en.
            </div>
          )}
          {view.status === 'expired' && (
            <div className="mt-5 rounded-xl bg-[#F7EEDC] p-4 text-sm text-[#7A5A1E]" role="status">
              <b>Giltighetstiden har gått ut ({svDate(view.expires_at)}).</b> Svara direkt på meddelandet om du vill ha en uppdaterad offert.
            </div>
          )}
          {view.status === 'accepted' && !view.thanks_in_place && (
            <div className="mt-5 rounded-xl bg-[#E8F1EA] p-4 text-sm text-[#3C6E4A]" role="status">
              <b>Tack {view.decided_name}!</b> Offerten godkändes {view.decided_at ? svDate(view.decided_at) : ''}. En bekräftelse med kvitto-PDF skickas till dig och {view.company.name} hör av sig för nästa steg.
            </div>
          )}
          {view.status === 'proceeded' && !view.thanks_in_place && (
            <div className="mt-5 rounded-xl bg-[#E8F1EA] p-4 text-sm text-[#3C6E4A]" role="status">
              <b>Tack {view.decided_name}!</b> {view.company.name} har fått besked att du vill gå vidare med prisuppskattningen och återkommer om nästa steg.
            </div>
          )}
          {view.status === 'withdrawn' && (
            <div className="mt-5 rounded-xl bg-[#F3F2EF] p-4 text-sm text-[#4A4458]" role="status">
              Offerten har dragits in. Hör av dig till {view.company.name} om du har frågor.
            </div>
          )}
          {view.status === 'declined' && !view.thanks_in_place && (
            <div className="mt-5 rounded-xl bg-[#F8ECE8] p-4 text-sm text-[#8A3A2E]" role="status">
              <b>Du har avböjt denna {estimate ? 'prisuppskattning' : 'offert'}.</b> {view.company.name} har meddelats.
              {view.decided_reason && <div className="mt-1 text-xs">Angiven anledning: {view.decided_reason}</div>}
            </div>
          )}

          {/* Overview */}
          <section className="mt-6">
            <h1 className="text-2xl font-normal text-[#2B2539]">
              {estimate ? `Prisuppskattning #${view.quote_nr}` : `Offert #${view.quote_nr}`}
            </h1>
            {addOnLabel && (
              <p className="mt-1 text-sm font-medium text-[#7B7486]">{addOnLabel}</p>
            )}
            <p className="mt-2 text-sm text-[#4A4458]">{view.job}</p>
            <dl className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl bg-[#F3F2EF] p-4 text-sm">
              <div>
                <dt className="text-xs text-[#7B7486]">Kund</dt>
                <dd className="font-medium text-[#2B2539]">
                  {view.customer.name}
                  {(view.customer.address || view.customer.place) && (
                    <span className="block text-xs font-normal text-[#7B7486]">
                      {view.customer.address || view.customer.place}
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[#7B7486]">Datum</dt>
                <dd className="font-medium text-[#2B2539]">{svDate(view.issued_at)}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#7B7486]">Giltig till</dt>
                <dd className="font-medium text-[#2B2539]">{svDate(view.expires_at)}</dd>
              </div>
            </dl>
          </section>

          {/* Quote lines */}
          <section className="mt-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#7B7486]">Specifikation (exkl. moms)</h2>
              <a
                href={pdfHref}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#EBE9E4] bg-white px-3 py-1.5 text-xs font-medium text-[#2B2539] hover:bg-[#F3F2EF]"
              >
                <Icon name="doc" />
                {view.has_accepted_pdf ? 'Ladda ner godkänd PDF' : 'Ladda ner PDF'}
              </a>
            </div>
            <div className="mt-3 overflow-hidden rounded-xl border border-[#EBE9E4]">
              {standardLines.map((l, idx) => (
                <div
                  key={`${l.t}-${idx}`}
                  className={`flex items-start justify-between gap-4 px-4 py-3 text-sm ${idx ? 'border-t border-[#EBE9E4]' : ''}`}
                >
                  <div>
                    <div className="font-medium text-[#2B2539]">{l.t}</div>
                    <div className="text-xs text-[#7B7486]">
                      {svNum(l.q)} {l.u} × {svNum(l.p)} kr · {l.typ === 'arbete' ? 'Arbete' : l.typ === 'material' ? 'Material' : 'Övrigt'}
                      {l.rot && l.typ === 'arbete' ? ' · ROT' : ''}
                    </div>
                  </div>
                  <div className="whitespace-nowrap font-medium text-[#2B2539]">{kr(l.q * l.p)}</div>
                </div>
              ))}

              {/* Optional add-ons */}
              {showAddOns && (
                <div className="border-t border-[#EBE9E4] bg-[#FAF9F6] px-4 py-3">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={addOn}
                      disabled={!isOpen || busy}
                      onChange={(e) => setAddOn(e.target.checked)}
                    />
                    <span className="grow text-sm">
                      <span className="font-medium text-[#2B2539]">
                        Tillval ({optionalLines.map((l) => l.t.replace(/^Tillval:\s*/i, '')).join(', ')})
                      </span>
                      <span className="block text-xs text-[#7B7486]">
                        {optionalLines.map((l) => `${svNum(l.q)} ${l.u} × ${svNum(l.p)} kr`).join(' · ')}
                      </span>
                    </span>
                    <span className="whitespace-nowrap text-sm font-medium text-[#2B2539]">
                      +{kr(optionalLines.reduce((s, l) => s + l.q * l.p, 0))}
                    </span>
                  </label>
                </div>
              )}

              {/* ROT owners selector (1 or 2 owners — no personnummer collected) */}
              {showRotSwitch && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EBE9E4] bg-[#FAF9F6] px-4 py-3 text-xs">
                  <div>
                    <span className="font-medium text-[#2B2539]">Antal ägare som delar på ROT</span>
                    <span className="block text-[#7B7486]">Max 50 000 kr/ägare. Inga personnummer lämnas här.</span>
                  </div>
                  <div className="inline-flex items-center gap-2" role="group" aria-label="Antal ägare för ROT">
                    <button
                      type="button"
                      aria-label="Färre ägare"
                      disabled={!isOpen || busy || owners <= 1}
                      onClick={() => setOwners(1)}
                      className="grid h-8 w-8 place-items-center rounded-full border! border-[#CFCBC2]! bg-white! text-base font-medium text-[#2B2539] transition-colors disabled:opacity-40"
                    >
                      −
                    </button>
                    <span
                      aria-live="polite"
                      aria-label={`${owners} ägare`}
                      className="grid h-8 w-8 place-items-center rounded-full bg-[#2B2539] text-sm font-semibold text-white"
                    >
                      {owners}
                    </span>
                    <button
                      type="button"
                      aria-label="Fler ägare"
                      disabled={!isOpen || busy || owners >= 2}
                      onClick={() => setOwners(2)}
                      className="grid h-8 w-8 place-items-center rounded-full border! border-[#CFCBC2]! bg-white! text-base font-medium text-[#2B2539] transition-colors disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                </div>
              )}

              {/* Summary */}
              <div className="border-t border-[#EBE9E4] px-4 py-3 text-xs text-[#4A4458] space-y-1.5">
                <div className="flex justify-between"><span>Arbete (exkl. moms)</span><span>{kr(totals.arb)}</span></div>
                <div className="flex justify-between"><span>Material &amp; övrigt (exkl. moms)</span><span>{kr(totals.mat)}</span></div>
                <div className="flex justify-between"><span>Summa exkl. moms</span><span>{kr(totals.exkl)}</span></div>
                <div className="flex justify-between"><span>Moms 25 %</span><span>{kr(totals.moms)}</span></div>
                <div className="flex justify-between"><span>Totalt inkl. moms</span><span>{kr(totals.inkl)}</span></div>
                {totals.av > 0 && (
                  <div className="flex justify-between font-medium text-[#3C6E4A]">
                    <span>ROT-avdrag 30 % ({owners} {owners === 1 ? 'ägare' : 'ägare'})</span>
                    <span>−{kr(totals.av)}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-[#EBE9E4] bg-[#F3F2EF] px-4 py-3.5 font-semibold text-[#2B2539]">
                <span>{totals.av > 0 ? 'Att betala efter ROT' : 'Totalt inkl. moms'}{estimate ? ' (ca)' : ''}</span>
                <span className="text-lg">{kr(totals.betala)}</span>
              </div>
            </div>
          </section>

          {/* Terms */}
          <section className="mt-5 rounded-xl bg-[#F3F2EF] p-4 text-xs leading-relaxed text-[#4A4458]">
            <b className="text-[#2B2539]">Villkor: </b>
            {estimate
              ? 'Detta är en prisuppskattning och inte en slutgiltig offert. Slutligt pris bekräftas efter genomgång eller platsbesök. '
              : 'Fast pris gäller enligt specifikationen ovan fram till giltighetsdatumet. '}
            {totals.av > 0 && 'ROT-avdrag förutsätter att du har rätt till avdraget enligt Skatteverkets regler. '}
            {view.company.terms_text}
          </section>

          {/* PORTAL_THANKS: the thanks sits where the decision buttons were, so the customer sees that something happened. */}
          {view.thanks_in_place && (view.status === 'accepted' || view.status === 'proceeded' || view.status === 'declined') && (
            <section ref={thanks} className={`mt-6 rounded-xl p-5 text-sm ${view.status === 'declined' ? 'bg-[#F8ECE8] text-[#8A3A2E]' : 'bg-[#E8F1EA] text-[#3C6E4A]'}`} role="status">
              {portalFirstName(view.decided_name) && <b>Tack {portalFirstName(view.decided_name)}! </b>}
              {view.status === 'accepted' && <>Offerten godkändes {view.decided_at ? svDate(view.decided_at) : ''}. En bekräftelse med kvitto-PDF skickas till dig och {view.company.name} hör av sig för nästa steg.</>}
              {view.status === 'proceeded' && <>{view.company.name} har fått besked att du vill gå vidare med prisuppskattningen och återkommer om nästa steg.</>}
              {view.status === 'declined' && <>Du har avböjt denna {estimate ? 'prisuppskattning' : 'offert'}. {view.company.name} har meddelats.
                {view.decided_reason && <div className="mt-1 text-xs">Angiven anledning: {view.decided_reason}</div>}</>}
            </section>
          )}

          {/* Action panel (open quotes only) */}
          {isOpen && (
            <section className="mt-6 rounded-xl border border-[#EBE9E4] p-5">
              <h2 className="text-base font-semibold text-[#2B2539]">
                {estimate ? 'Vill du gå vidare med prisuppskattningen?' : 'Godkänn offerten'}
              </h2>
              <p className="mt-1 text-xs text-[#7B7486]">
                {estimate
                  ? 'Inte bindande — företaget får besked att prisnivån känns bra och återkommer om nästa steg.'
                  : 'Fyll i ditt namn och bekräfta för att godkänna offerten. En kopia skickas till din e-post.'}
              </p>

              <div className="mt-4 space-y-3">
                <label className="block text-xs font-medium text-[#4A4458]">
                  Ditt namn
                  <input
                    type="text"
                    maxLength={120}
                    value={name}
                    disabled={busy}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EBE9E4] px-3 py-2 text-sm text-[#2B2539]"
                  />
                </label>

                {estimate ? (
                  <label className="block text-xs font-medium text-[#4A4458]">
                    Meddelande (valfritt)
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={comment}
                      disabled={busy}
                      onChange={(e) => setComment(e.target.value)}
                      placeholder="Något du vill att vi ska veta"
                      className="mt-1 w-full rounded-lg border border-[#EBE9E4] px-3 py-2 text-sm text-[#2B2539]"
                    />
                  </label>
                ) : (
                  <label className="flex items-start gap-2.5 text-xs text-[#4A4458] cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={confirmed}
                      disabled={busy}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    <span>
                      Jag har läst och godkänner Offert #{view.quote_nr} ({kr(totals.betala)}{' '}
                      {totals.av > 0 ? 'efter ROT' : 'inkl. moms'}).
                    </span>
                  </label>
                )}

                {error && (
                  <p className="text-xs font-medium text-[#8A3A2E]" role="alert">
                    {error}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button
                    variant="prototype"
                    type="button"
                    disabled={busy}
                    className="rounded-full! bg-[#2B2539]! px-6! py-3! text-sm! font-semibold! text-white! hover:bg-[#3a334c]!"
                    onClick={() => void handleDecision(estimate ? 'proceeded' : 'accepted')}
                  >
                    {busy ? 'Skickar…' : estimate ? 'Ja, gå vidare' : 'Godkänn offert'}
                  </Button>
                  <Button
                    variant="prototype"
                    type="button"
                    disabled={busy}
                    className="rounded-full! border! border-[#CFCBC2]! bg-white! px-6! py-3! text-sm! font-medium! text-[#2B2539]! hover:bg-[#F3F2EF]!"
                    onClick={() => setDeclineOpen((o) => !o)}
                  >
                    Avböj
                  </Button>
                </div>

                {declineOpen && (
                  <div className="mt-3 rounded-xl bg-[#FAF9F6] border border-[#EBE9E4] p-4 space-y-3">
                    <label className="block text-xs font-medium text-[#4A4458]">
                      Anledning till att du avböjer (valfritt)
                      <textarea
                        rows={2}
                        maxLength={1000}
                        value={declineReason}
                        disabled={busy}
                        onChange={(e) => setDeclineReason(e.target.value)}
                        placeholder="T.ex. valde annan lösning, avvaktar med projektet eller för högt pris"
                        className="mt-1 w-full rounded-lg border border-[#EBE9E4] bg-white px-3 py-2 text-sm text-[#2B2539]"
                      />
                    </label>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="prototype"
                        type="button"
                        disabled={busy}
                        className="rounded-full! bg-[#8A3A2E]! px-5! py-2.5! text-sm! font-medium! text-white!"
                        onClick={() => void handleDecision('declined')}
                      >
                        {busy ? 'Skickar…' : 'Bekräfta avböj'}
                      </Button>
                      <Button
                        variant="prototype"
                        type="button"
                        disabled={busy}
                        className="rounded-full! border! border-[#CFCBC2]! bg-white! px-5! py-2.5! text-sm! text-[#4A4458]!"
                        onClick={() => setDeclineOpen(false)}
                      >
                        Avbryt
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Previously sent versions (never unsent internal drafts) */}
          {view.history.length > 0 && (
            <section className="mt-6 border-t border-[#EBE9E4] pt-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#7B7486]">Tidigare skickade versioner</h2>
              <div className="mt-2 space-y-2">
                {view.history.map((h) => {
                  const expanded = openHistoryId === h.id;
                  return (
                    <div key={h.id} className="rounded-xl border border-[#EBE9E4]">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setOpenHistoryId(expanded ? null : h.id)}
                        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs text-[#2B2539]"
                      >
                        <span>
                          <b>Version {h.quote_version}</b> · {h.prisform === 'fast' ? 'Fast pris' : 'Prisuppskattning'} · {svDate(h.created_at)}
                        </span>
                        <span className="font-semibold">
                          {kr(h.totals.betala)} {h.totals.av > 0 ? 'efter ROT' : 'inkl. moms'}
                        </span>
                      </button>
                      {expanded && (
                        <div className="border-t border-[#EBE9E4] bg-[#FAF9F6] px-4 py-3 text-xs text-[#4A4458] space-y-1">
                          {h.lines.map((l, i) => (
                            <div key={i} className="flex justify-between gap-2">
                              <span>{l.t} · {svNum(l.q)} {l.u}{l.opt ? ' (tillval)' : ''}</span>
                              <span>{kr(l.q * l.p)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Footer */}
          <footer className="mt-6 border-t border-[#EBE9E4] pt-4 text-xs text-[#7B7486]">
            <p>Har du frågor? Svara direkt på meddelandet från {view.company.name}.</p>
            <p className="mt-1">
              {[
                view.company.name,
                view.company.org_nr ? `Org.nr ${view.company.org_nr}` : null,
                view.company.phone,
                view.company.email,
                view.company.address,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </footer>
        </article>
      </div>
    </main>
  );
}
