// COMPANY_DEACTIVATION_NOTIFY=true (default off). Called only after manageAccess authorizes a platform admin.
// Separate from mailbox disconnection and retention warnings; no provider/channel changes or scheduled work.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { noticeCardHtml } from './notice-card-mail';
import { isResendEnabled, parseResendFromAddress, sendResendSystemEmail } from './resend.server';

type Db = SupabaseClient<Database>;
type Env = Record<string, string | undefined>;
const NOTICE = 'Företaget är avaktiverat, men informationsmejlet kunde inte skickas till alla medlemmar.';

export function companyDeactivationNotifyEnabled(env: Env = process.env): boolean {
  return env['COMPANY_DEACTIVATION_NOTIFY'] === 'true';
}

/** Conditional update prevents duplicate notices for an already inactive company or concurrent clicks. */
export async function deactivateCompanyAndNotify(
  db: Db,
  companyId: string,
  appUrl: string,
  audit: () => Promise<void>,
  env: Env = process.env,
  send: typeof sendResendSystemEmail = sendResendSystemEmail,
): Promise<{ notice?: string }> {
  if (!companyDeactivationNotifyEnabled(env)) return {};
  const changed = await db.from('companies').update({ active: false }).eq('id', companyId).eq('active', true)
    .select('name,updated_at').maybeSingle();
  if (changed.error) throw new Error('Kunde inte ändra företagets status.');
  if (!changed.data) return {};
  await audit();
  if (!isResendEnabled(env)) return { notice: NOTICE };

  const named = changed.data.name?.trim().replaceAll('*', '') || null;
  const company = named ?? 'Ditt företag';
  const paragraphs = [
    `**${company}** har avaktiverats i estim. Du kan därför inte längre använda företagets arbetsyta.`,
    'Avaktiveringen innebär inte att företagets uppgifter har raderats.',
    'Har du frågor eller vill ni fortsätta använda estim? Kontakta support@estim.se.',
  ];
  const subject = `${company} har avaktiverats i estim`;
  const html = noticeCardHtml({
    preheader: subject, pill: { text: 'Avaktiverat', tone: 'amber' }, heading: 'Ditt företag har avaktiverats',
    paragraphs, ...(named ? { rows: [['Företag', named], ['Status', 'Avaktiverat']] as [string, string][] } : {}), footer: 'Har du frågor? Kontakta estim på support@estim.se.',
  }, appUrl);
  const text = paragraphs.map(p => p.replaceAll('**', '')).join('\n\n');
  const seen = new Set<string>();
  let failed = false;
  try {
    for (let offset = 0; ; offset += 100) {
      const members = await db.from('company_members').select('user_id').eq('company_id', companyId)
        .order('user_id').range(offset, offset + 99);
      if (members.error) { failed = true; break; }
      const rows = members.data ?? [];
      for (const member of rows) {
        try {
          const user = await db.auth.admin.getUserById(member.user_id);
          const address = parseResendFromAddress(user.data.user?.email);
          if (user.error || !address) { failed = true; continue; }
          if (seen.has(address)) continue;
          seen.add(address);
          await send({ to: address, subject, html, text,
            idempotencyKey: `deactivation:${companyId}:${changed.data.updated_at.replace(/[^A-Za-z0-9]/g, '')}:${member.user_id}` }, env);
        } catch { failed = true; }
      }
      if (rows.length < 100) break;
    }
  } catch { failed = true; }
  // No addresses, customer content, or provider error text in logs or the returned notice.
  if (failed) console.error('[deactivation-notify] information mail failed');
  return failed ? { notice: NOTICE } : {};
}