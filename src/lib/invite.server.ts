// Invitation flow v2 (flag INVITE_FLOW_V2, off by default): server-only helpers for sending and reading invitations.
// The mail goes out through Resend with our own link (/inbjudan?token=…), valid as long as the invitation row.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { brandedEmailHtml } from '../../supabase/functions/_shared/notify-layout';
import { hashInvitation } from './access.server';
import { accessErrorMessage } from './access-rules';
import { isResendEnabled, sendResendSystemEmail } from './resend.server';
import { inviteCardMail, inviteMailCardEnabled } from './invite-card-mail';
import { classifySendError, inviteEmailContent, inviteIdempotencyKey, readLookup, INVITE_NOT_SENT_MESSAGE, INVITE_UNCERTAIN_MESSAGE, type InvitationLookup } from './invite-rules';

type Db = SupabaseClient<Database>;
type Env = Record<string, string | undefined>;

export function inviteFlowV2Enabled(env: Env = process.env): boolean {
  return env['INVITE_FLOW_V2'] === 'true';
}

/** Hashes the token (always lower case) and reads the invitation through the service-role lookup. */
export async function lookupInvitation(db: Db, token: string): Promise<{ hash: string; lookup: InvitationLookup }> {
  const hash = await hashInvitation(token.toLowerCase());
  const result = await db.rpc('estim_invitation_lookup', { hashed: hash });
  if (result.error) throw new Error('Inbjudan kunde inte kontrolleras. Försök igen.');
  return { hash, lookup: readLookup(result.data) };
}

export interface SendInput {
  companyId: string;
  actor: string;
  recipient: string;
  role: 'ägare' | 'användare';
  companyName: string | null;
  inviterName: string | null;
  /** The first owner of a company created in the admin panel; the mail welcomes them instead of naming an inviter. */
  newCompany?: boolean;
  origin: string;
  expiresAt: string;
}

export type SendOutcome = { result: 'sent'; invitationId: string } | { result: 'uncertain'; invitationId: string };

/**
 * Saves a new invitation row and mails it. "Skicka igen" also saves a new row, so the old link keeps working until the
 * new mail has gone out; estim_finish_invitation_send then revokes the older open ones. A send that surely failed
 * revokes only the new row; one that may have gone out is retried once with the same idempotency key and is never
 * revoked. Throws a Swedish message; never logs addresses or tokens.
 */
export async function sendInvitation(db: Db, input: SendInput, env: Env = process.env, send = sendResendSystemEmail): Promise<SendOutcome> {
  if (!isResendEnabled(env)) throw new Error('Inbjudningar kan inte mejlas: e-posttjänsten är inte aktiverad.');
  const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const hash = await hashInvitation(token);
  const saved = await db.rpc('estim_save_invitation', { cid: input.companyId, actor: input.actor, recipient: input.recipient, invited_role: input.role, hashed: hash, expiry: input.expiresAt });
  if (saved.error || !saved.data) throw new Error(accessErrorMessage(saved.error, 'Kunde inte skapa inbjudan.'));
  const invitationId = saved.data;
  const link = `${input.origin}/inbjudan?token=${token}`;
  // INVITE_MAIL_CARD: the card-layout mail; off keeps today's mail byte for byte.
  const body = inviteMailCardEnabled(env)
    ? inviteCardMail({ inviterName: input.inviterName, companyName: input.companyName, role: input.role, newCompany: input.newCompany === true, link, appUrl: input.origin })
    : (() => {
        const content = inviteEmailContent({ inviterName: input.inviterName, companyName: input.companyName, newCompany: input.newCompany === true, link });
        return {
          subject: content.subject,
          text: content.text,
          html: brandedEmailHtml({ preheader: content.preheader, iconEntity: '&#9993;&#65038;', heading: content.heading, paragraphs: content.paragraphs, button: content.button, footer: content.footer, appUrl: input.origin }),
        };
      })();
  const mail = {
    to: input.recipient,
    subject: body.subject,
    text: body.text,
    html: body.html,
    idempotencyKey: inviteIdempotencyKey(invitationId, hash),
  };
  let maybeSent = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await send(mail, env);
      const finished = await db.rpc('estim_finish_invitation_send', { cid: input.companyId, iid: invitationId });
      // The mail is out either way; an older link that stays open is still bound to the same address and company.
      if (finished.error) console.error('[invite] finish after send failed', finished.error.code ?? 'unknown');
      return { result: 'sent', invitationId };
    } catch (error) {
      const kind = classifySendError(error);
      console.error('[invite] send failed', kind, error instanceof Error ? error.message.slice(0, 40) : 'unknown');
      if (kind === 'unknown') { maybeSent = true; continue; }
      if (maybeSent) break;
      const revoked = await db.from('company_invitations').update({ revoked_at: new Date().toISOString() }).eq('id', invitationId).is('accepted_at', null);
      if (revoked.error) console.error('[invite] revoke after failed send failed', revoked.error.code ?? 'unknown');
      throw new Error(INVITE_NOT_SENT_MESSAGE);
    }
  }
  return { result: 'uncertain', invitationId };
}

export { INVITE_UNCERTAIN_MESSAGE };
