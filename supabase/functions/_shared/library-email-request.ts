// Provider payload preparation only. No secrets, recipient discovery, storage reads or sends happen here.
// API references: https://developer.unipile.com/v2.0/reference/api-usage#sending-files
// https://developer.nylas.com/docs/cookbook/email/attachments/send-attachments/
export interface LibraryEmailAttachment { filename: string; contentType: string; bytes: Uint8Array }
export interface LibraryEmailReply {
  to: { email: string; name?: string };
  subject: string;
  /** Already escaped by the existing renderHtml helper. */
  html: string;
  replyToMessageId: string | null;
  attachments: LibraryEmailAttachment[];
  /** IP_EMAIL_LOOP_GUARD: headers on an AI reply (both providers take `custom_headers: [{ name, value }]`). */
  customHeaders?: readonly { name: string; value: string }[] | undefined;
}

export function buildLibraryEmailRequest(provider: 'nylas' | 'unipile', input: LibraryEmailReply): { body: BodyInit; headers: Headers } {
  if (!/^[^\s<>@,";:()]+@[^\s<>@,"';:()]+\.[^\s<>@,"';:()]+$/.test(input.to.email)) throw new Error('invalid-recipient');
  const subject = input.subject.replace(/[\r\n]/g, ' ').slice(0, 300);
  const name = input.to.name?.replace(/[\r\n]/g, ' ').slice(0, 100);
  const headers = new Headers();
  const custom = input.customHeaders?.length ? input.customHeaders.map((h) => ({ name: h.name, value: h.value })) : null;
  // Every file has already passed the private-original and aggregate byte checks before this builder is used.
  // Multipart avoids both providers' small JSON/base64 limits and never changes file bytes.
  if (input.attachments.length) {
    const form = new FormData();
    if (provider === 'nylas') {
      form.set('message', JSON.stringify({ to: [{ email: input.to.email, ...(name ? { name } : {}) }], subject, body: input.html,
        ...(input.replyToMessageId ? { reply_to_message_id: input.replyToMessageId } : {}),
        ...(custom ? { custom_headers: custom } : {}) }));
    } else {
      form.set('to[0][email]', input.to.email);
      if (name) form.set('to[0][display_name]', name);
      form.set('subject', subject); form.set('html', input.html);
      if (input.replyToMessageId) form.set('reply_to_provider_id', input.replyToMessageId);
      custom?.forEach((h, i) => { form.set(`custom_headers[${i}][name]`, h.name); form.set(`custom_headers[${i}][value]`, h.value); });
    }
    input.attachments.forEach((attachment, index) => {
      const filename = attachment.filename.replace(/[/\\\r\n]/g, '_');
      const bytes = new Uint8Array(attachment.bytes);
      form.append(provider === 'nylas' ? filename : `attachments[${index}]`, new Blob([bytes], { type: attachment.contentType }), filename);
    });
    // The fetch implementation must not set Content-Type; it supplies the multipart boundary itself.
    return { body: form, headers };
  }
  headers.set('Content-Type', 'application/json');
  return { headers, body: JSON.stringify(provider === 'nylas' ? {
    to: [{ email: input.to.email, ...(name ? { name } : {}) }], subject, body: input.html,
    ...(input.replyToMessageId ? { reply_to_message_id: input.replyToMessageId } : {}),
    ...(custom ? { custom_headers: custom } : {}),
  } : {
    to: [{ email: input.to.email, ...(name ? { display_name: name } : {}) }], subject, html: input.html,
    ...(input.replyToMessageId ? { reply_to_provider_id: input.replyToMessageId } : {}),
    ...(custom ? { custom_headers: custom } : {}),
  }) };
}