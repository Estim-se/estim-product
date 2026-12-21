// Chooses the mail provider. New connections use EMAIL_PROVIDER ("unipile" or "nylas", default "nylas");
// an existing connection is always served by the provider that created it, recognised by its id
// (Unipile account ids start with "acc_", Nylas grant ids are UUIDs). Both can therefore run side by side
// while companies reconnect, and switching back only means changing the secret.

import {
  revokeGrant,
  sendReply as nylasSendReply,
  sendReplyWithMeta as nylasSendReplyWithMeta,
} from "./nylas.ts";
import { deleteAccount, isUnipileAccount, normalizeMessageId, sendEmail } from "./unipile.ts";
import type { LibraryEmailAttachment } from "./library-email-request.ts";
import { AUTO_REPLY_HEADER_TIERS, refusedRequest } from "./mail-intake.ts";

export type ProviderName = "nylas" | "unipile";

export function activeProvider(): ProviderName {
  return Deno.env.get("EMAIL_PROVIDER")?.trim().toLowerCase() === "unipile" ? "unipile" : "nylas";
}

export function providerOf(connectionId: string): ProviderName {
  return isUnipileAccount(connectionId) ? "unipile" : "nylas";
}

/** Sends a reply through the connection's own provider. `html` must already be safe. */
export async function sendReply(args: {
  grantId: string;
  to: { email: string; name?: string | undefined };
  subject: string;
  html: string;
  replyToMessageId?: string | null | undefined;
  fallbackHtml?: string | null | undefined;
}): Promise<string> {
  if (providerOf(args.grantId) === "unipile") {
    return await sendEmail({
      accountId: args.grantId,
      to: args.to,
      subject: args.subject,
      html: args.html,
      replyToId: args.replyToMessageId ?? null,
      fallbackHtml: args.fallbackHtml ?? null,
    });
  }
  return await nylasSendReply(args);
}

/** Sends a reply through the connection's own provider and returns both provider id and RFC Message-ID (for threading). */
export async function sendReplyWithRfcId(args: {
  grantId: string;
  to: { email: string; name?: string | undefined };
  subject: string;
  html: string;
  replyToMessageId?: string | null | undefined;
  fallbackHtml?: string | null | undefined;
  attachments?: LibraryEmailAttachment[] | undefined;
  requireProviderId?: boolean | undefined;
  newMailOnInvalidReply?: boolean | undefined;
  onSentAsNew?: (() => void) | undefined;
  prepareFallback?: (() => Promise<{ html: string; attachments?: LibraryEmailAttachment[] | undefined } | null>) | undefined;
  /**
   * IP_EMAIL_LOOP_GUARD: mark an AI reply (AUTO_REPLY_HEADER_TIERS). A provider that refuses the request (400/422:
   * nothing was sent) gets it again with only the X- headers (Microsoft Graph refuses others), then without any, so
   * the marker can never cost the reply.
   */
  autoReplyHeaders?: boolean | undefined;
}): Promise<{ id: string; rfcMessageId: string | null }> {
  if (!args.autoReplyHeaders) return await sendWithHeaders(args, undefined);
  const { autoReplyHeaders: _, ...plain } = args;
  for (const headers of AUTO_REPLY_HEADER_TIERS) {
    try {
      return await sendWithHeaders(plain, headers);
    } catch (e) {
      if (!refusedRequest(e)) throw e;
      console.warn(`[mail] provider refused ${headers.length} auto-reply headers, trying fewer`);
    }
  }
  return await sendWithHeaders(plain, undefined);
}

async function sendWithHeaders(
  args: Omit<Parameters<typeof sendReplyWithRfcId>[0], "autoReplyHeaders">,
  customHeaders: readonly { name: string; value: string }[] | undefined,
): Promise<{ id: string; rfcMessageId: string | null }> {
  if (providerOf(args.grantId) === "unipile") {
    const id = await sendEmail({
      accountId: args.grantId,
      to: args.to,
      subject: args.subject,
      html: args.html,
      replyToId: args.replyToMessageId ?? null,
      fallbackHtml: args.fallbackHtml ?? null,
      attachments: args.attachments,
      requireProviderId: args.requireProviderId,
      newMailOnInvalidReply: args.newMailOnInvalidReply,
      onSentAsNew: args.onSentAsNew,
      prepareFallback: args.prepareFallback,
      ...(customHeaders ? { customHeaders } : {}),
    });
    return { id, rfcMessageId: normalizeMessageId(id) };
  }
  return await nylasSendReplyWithMeta(customHeaders ? { ...args, customHeaders } : args, true);
}

/**
 * Removes the connection at its provider. true when the provider confirmed it (2xx, or 404: already gone).
 * Callers decide WHETHER to revoke through connection-binding.ts (never an id still referenced by another row).
 */
export async function revokeConnection(connectionId: string): Promise<boolean> {
  return providerOf(connectionId) === "unipile"
    ? await deleteAccount(connectionId)
    : await revokeGrant(connectionId);
}
