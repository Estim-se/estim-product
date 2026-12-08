import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.0';
import { DOCUMENT_URL_SECONDS, documentFilename, documentsEnabled, documentPromiseWithoutAttachment } from './document-policy.ts';
import { deliverWhatsApp, PHONE_NUMBER_ID, WA_SENDER_MISSING, type WhatsAppInput } from './whatsapp.ts';
import { claimManualAttachment, libraryFileCurrent, loadManualAttachments, manualAttachmentBucket, manualAttachmentFilename, markManualAttachment } from './manual-attachments.ts';
import { loadSentQuoteForMessage, QUOTE_PDF_BUCKET, sentQuoteFilename } from './sent-quote-delivery.ts';

// Exactly one WhatsApp channel row per company (UNIQUE(company_id,type)); a failed lookup or invalid id blocks delivery.
export async function resolveWhatsAppSender(db: SupabaseClient, companyId: string): Promise<string | null> {
  if (!companyId) return null;
  const row = await db.from('channels').select('company_id,phone_number_id').eq('company_id', companyId).eq('type', 'wa').maybeSingle();
  if (row.error) throw new Error('WhatsApp sender lookup failed');
  const id = row.data?.company_id === companyId ? String(row.data.phone_number_id ?? '').trim() : '';
  return PHONE_NUMBER_ID.test(id) ? id : null;
}

// Reservations are created atomically with the outgoing message. Never retry an
// uncertain document delivery: the durable reservation prevents duplicates.
export async function deliverDocumentReply(
  db: SupabaseClient,
  messageId: string,
  callerInput: WhatsAppInput,
  opts?: { quoteDelivery?: boolean },
) {
  const company = await db.from('messages').select('company_id,thread_id,document_ids').eq('id', messageId).single();
  if (!company.data || company.error) throw new Error('Message missing');
  const cid = company.data.company_id;
  // The sender is always the message's own company number; any caller-supplied value is discarded.
  const sender = await resolveWhatsAppSender(db, cid);
  if (!sender) return { sent: false, error: WA_SENDER_MISSING, providerId: null };
  const input: WhatsAppInput = { ...callerInput, phoneNumberId: sender };
  const [setting, reservations] = await Promise.all([
    db.from('companies').select('settings').eq('id', cid).single(),
    db.from('company_document_deliveries').select('*').eq('message_id', messageId).eq('company_id', cid).order('created_at').order('id'),
  ]);
  if (setting.error || reservations.error) throw new Error('Document lookup failed');
  const rows = reservations.data ?? [];
  const fail = (error: string) => ({ sent: false, error, providerId: null });
  // Attachments a person chose (docs/inbox/manual-attachments.sql); none before that SQL is applied.
  const manual = await loadManualAttachments(db, cid, messageId);
  if (!manual.ok) return fail('Bilagorna kunde inte läsas. Försök igen.');
  // Approved quote PDF snapshot (docs/quotes/quote-delivery.sql, flag QUOTE_DELIVERY). Never loaded for auto-replies.
  const quoteRow = opts?.quoteDelivery
    ? await loadSentQuoteForMessage(db, cid, messageId)
    : { ok: true as const, quote: null };
  if (!quoteRow.ok) return fail('Offert-PDF:en kunde inte läsas. Försök igen.');
  if (!documentsEnabled(setting.data?.settings) && (rows.length || company.data.document_ids?.length)) {
    return fail('Dokumentutskick är avstängt. Skapa ett nytt AI-svar innan du skickar.');
  }
  if (!rows.length && !manual.rows.length && !quoteRow.quote) {
    if (company.data.document_ids?.length) return fail('Dokumentet är borttaget eller redan skickat. Skapa ett nytt AI-svar.');
    if (documentPromiseWithoutAttachment(input.text, 0)) return fail('Svaret lovar ett dokument utan bilaga. Skapa ett nytt AI-svar.');
    return deliverWhatsApp(input);
  }
  if (!rows.length && company.data.document_ids?.length) return fail('Dokumentet är borttaget eller redan skickat. Skapa ett nytt AI-svar.');
  if (rows.length && rows.length !== new Set(company.data.document_ids ?? []).size) return fail('Alla valda dokument kunde inte reserveras. Skapa ett nytt AI-svar.');
  // Resolve all originals before sending anything; do not send stale/replaced files.
  type Outgoing = { name: string; url: string; filename: string; claim: () => Promise<boolean>; settle: (sent: boolean, providerId: string | null) => Promise<boolean> };
  const documents: Outgoing[] = [];
  if (quoteRow.quote) {
    const signed = await db.storage.from(QUOTE_PDF_BUCKET).createSignedUrl(quoteRow.quote.pdfPath, DOCUMENT_URL_SECONDS);
    if (signed.error || !signed.data?.signedUrl) return fail('Offert-PDF:ens länk kunde inte skapas.');
    const qName = quoteRow.quote.prisform === 'fast'
      ? `Offert #${quoteRow.quote.quoteNr}`
      : `Prisuppskattning #${quoteRow.quote.quoteNr}`;
    documents.push({
      name: qName,
      url: signed.data.signedUrl,
      filename: sentQuoteFilename(quoteRow.quote.quoteNr, quoteRow.quote.prisform),
      claim: async () => true,
      settle: async () => true,
    });
  }
  for (const row of rows) {
    if (row.state !== 'reserved') return fail('Dokumentutskicket har redan behandlats.');
    const original = await db.from('company_documents').select('*').eq('id', row.document_id).eq('company_id', cid).maybeSingle();
    if (original.error || !original.data || original.data.file_path !== row.file_path) return fail('Dokumentet har ändrats eller tagits bort. Skapa ett nytt AI-svar.');
    const signed = await db.storage.from('company-documents').createSignedUrl(row.file_path, DOCUMENT_URL_SECONDS);
    if (signed.error || !signed.data?.signedUrl) return fail('Dokumentlänken kunde inte skapas.');
    documents.push({ name: row.name, url: signed.data.signedUrl, filename: documentFilename(original.data),
      // Persist the attempted state before the request, including ambiguous failures.
      claim: async () => { const a = await db.from('company_document_deliveries').update({ state: 'attempted' }).eq('id', row.id).eq('state', 'reserved').select('id').single(); return !a.error && Boolean(a.data); },
      settle: async (sent, providerId) => !(await db.from('company_document_deliveries').update({ state: sent ? 'sent' : 'unknown', provider_message_id: providerId }).eq('id', row.id)).error });
  }
  for (const a of manual.rows) {
    if (a.state !== 'reserved') return fail('Bilagan har redan behandlats.');
    if (!await libraryFileCurrent(db, cid, a)) return fail('Ett bifogat dokument har ändrats eller tagits bort. Bifoga det igen.');
    const signed = await db.storage.from(manualAttachmentBucket(a.kind)).createSignedUrl(a.filePath, DOCUMENT_URL_SECONDS);
    if (signed.error || !signed.data?.signedUrl) return fail('Bilagans länk kunde inte skapas.');
    documents.push({ name: a.fileName, url: signed.data.signedUrl, filename: manualAttachmentFilename(a),
      claim: () => claimManualAttachment(db, a.id),
      settle: (sent, providerId) => markManualAttachment(db, a.id, sent ? 'sent' : 'unknown', providerId) });
  }
  let providerId: string | null = null;
  if (documents.length > 1) {
    const result = await deliverWhatsApp(input);
    if (!result.sent) return result;
    providerId = result.providerId;
  }
  for (const doc of documents) {
    if (!await doc.claim()) return fail('Dokumentutskicket kunde inte reserveras.');
    const result = await deliverWhatsApp({ ...input, text: documents.length === 1 ? input.text : doc.name, documentUrl: doc.url, documentFilename: doc.filename });
    if (!await doc.settle(result.sent, result.providerId)) return fail('Dokumentets leveransstatus kunde inte sparas.');
    if (!result.sent) return result;
    providerId ??= result.providerId;
  }
  return { sent: true, error: null, providerId };
}