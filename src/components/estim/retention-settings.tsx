import { useEffect, useState, type FormEvent } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { loadRetention, saveRetention, type RetentionPanel } from '@/lib/retention.functions';
import { notice, parseWarningDays, warningDaysProblem, type RetentionSettings } from '@/lib/retention-rules';

export const GDPR_WARNING = 'Radering är avstängd. Personuppgifter sparas då utan tidsgräns, vilket kan strida mot GDPR:s krav på att inte spara uppgifter längre än nödvändigt. Stäng bara av tillfälligt, till exempel under utveckling.';

type Form = { accountDays: string; companyDays: string; accountWarnings: string; companyWarnings: string; accountOn: boolean; companyOn: boolean };
const toForm = (s: RetentionSettings): Form => ({
  accountDays: String(s.accountDays), companyDays: String(s.companyDays),
  accountWarnings: s.accountWarningDays.join(', '), companyWarnings: s.companyWarningDays.join(', '),
  accountOn: s.accountDeletionEnabled, companyOn: s.companyDeletionEnabled,
});

/** Turns the form into settings, or a Swedish problem. */
export function formSettings(form: Form): RetentionSettings | string {
  const accountDays = Number(form.accountDays), companyDays = Number(form.companyDays);
  if (![accountDays, companyDays].every(d => Number.isInteger(d) && d >= 30 && d <= 3650)) return 'Antal dagar ska vara mellan 30 och 3650.';
  const accountWarningDays = parseWarningDays(form.accountWarnings), companyWarningDays = parseWarningDays(form.companyWarnings);
  if (!accountWarningDays || !companyWarningDays) return 'Skriv varningsdagarna som siffror med komma emellan, till exempel 14, 9, 4, 3, 2, 1.';
  const problem = warningDaysProblem(accountWarningDays, accountDays) ?? warningDaysProblem(companyWarningDays, companyDays);
  if (problem) return problem;
  return { accountDays, companyDays, accountWarningDays, companyWarningDays, accountDeletionEnabled: form.accountOn, companyDeletionEnabled: form.companyOn };
}

/** Platform admins: days before deletion, warning days and the on/off switches (ACCOUNT_RETENTION / COMPANY_RETENTION). */
export function RetentionSettingsCard() {
  const load = useServerFn(loadRetention), save = useServerFn(saveRetention);
  const [panel, setPanel] = useState<RetentionPanel | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [message, setMessage] = useState(''), [busy, setBusy] = useState(false);

  async function refresh() {
    try { const p = await load(); setPanel(p); if (p.enabled) setForm(toForm(p.settings)); } catch { setPanel({ enabled: false }); }
  }
  useEffect(() => { void refresh(); /* once per mount */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!panel?.enabled || !form) return null;
  const current = panel;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    const settings = formSettings(form);
    if (typeof settings === 'string') { setMessage(settings); return; }
    const turningOn = [
      !current.settings.accountDeletionEnabled && settings.accountDeletionEnabled ? `${current.waiting.accounts} konton utan företag får sin första varning vid nästa dagliga körning. Inget konto raderas förrän tidigast ${notice(settings.accountWarningDays)} dagar efter första varningen.` : '',
      !current.settings.companyDeletionEnabled && settings.companyDeletionEnabled ? `${current.waiting.companies} avaktiverade företag får sin första varning vid nästa dagliga körning. Inget företag raderas förrän tidigast ${notice(settings.companyWarningDays)} dagar efter första varningen.` : '',
    ].filter(Boolean);
    if (turningOn.length && !window.confirm(`Slå på radering?\n\n${turningOn.join('\n\n')}`)) return;
    setBusy(true); setMessage('');
    try { await save({ data: settings }); setMessage('Inställningarna för radering är sparade.'); await refresh(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Inställningarna kunde inte sparas.'); }
    finally { setBusy(false); }
  }
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const off = (panel.accounts && !form.accountOn) || (panel.companies && !form.companyOn);

  return <form className="management-create mt24" onSubmit={submit} aria-label="Radering av konton och företag">
    <h2>Radering av konton och företag</h2>
    <p className="muted small mt8">Varningsdagar räknas som dagar före raderingen. Den första varningen kommer alltid minst en vecka innan.</p>
    {off && <p className="price-warn small mt12" role="note">{GDPR_WARNING}</p>}
    {panel.accounts && <fieldset className="mt16"><legend><b>Konton utan företag</b></legend>
      <label className="row gap-3 mt8"><input type="checkbox" checked={form.accountOn} onChange={e => set({ accountOn: e.target.checked })} />Radera konton</label>
      <div className="grid2 mt8">
        <label className="field">Dagar innan radering<input className="input" inputMode="numeric" value={form.accountDays} onChange={e => set({ accountDays: e.target.value })} /></label>
        <label className="field">Varningsdagar före radering<input className="input" value={form.accountWarnings} onChange={e => set({ accountWarnings: e.target.value })} /></label>
      </div>
    </fieldset>}
    {panel.companies && <fieldset className="mt16"><legend><b>Avaktiverade företag</b></legend>
      <label className="row gap-3 mt8"><input type="checkbox" checked={form.companyOn} onChange={e => set({ companyOn: e.target.checked })} />Radera företag</label>
      <div className="grid2 mt8">
        <label className="field">Dagar innan radering<input className="input" inputMode="numeric" value={form.companyDays} onChange={e => set({ companyDays: e.target.value })} /></label>
        <label className="field">Varningsdagar före radering<input className="input" value={form.companyWarnings} onChange={e => set({ companyWarnings: e.target.value })} /></label>
      </div>
      <p className="muted small mt8">Medlemmarnas konton raderas med företaget, utom för den som har en öppen inbjudan till ett annat företag.</p>
    </fieldset>}
    <Button variant="prototype" className="btn btn-primary mt16" disabled={busy} type="submit">Spara inställningar för radering</Button>
    {message && <p role="status" className="mt12">{message}</p>}
  </form>;
}
