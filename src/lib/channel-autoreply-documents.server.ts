import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { prepareAutoReplyDocuments, type AutoReplyDocumentReservation } from './channel-autoreply-documents';

/** Called only with a reserved outgoing message, never with browser-selected company/path values. */
export async function loadAutoReplyEmailDocuments(db: SupabaseClient<Database>, messageId: string, companyId: string) {
  const message = await db.from('messages').select('text,document_ids,delivery_status,channel')
    .eq('id', messageId).eq('company_id', companyId).single();
  if (message.error || !message.data || message.data.delivery_status !== 'sending' || message.data.channel !== 'email') {
    throw new Error('invalid-message');
  }
  const reserved = await db.from('company_document_deliveries').select('document_id,file_path,state')
    .eq('company_id', companyId).eq('message_id', messageId);
  if (reserved.error) throw new Error('document-lookup-failed');
  const reservations: AutoReplyDocumentReservation[] = (reserved.data ?? []).map(row => ({
    documentId: row.document_id, filePath: row.file_path, state: row.state,
  }));
  return prepareAutoReplyDocuments({ companyId, text: message.data.text, selected: message.data.document_ids, reservations }, {
    original: async (cid, id) => {
      const result = await db.from('company_documents').select('id,name,doc_type,description,file_path,file_name')
        .eq('company_id', cid).eq('id', id).maybeSingle();
      if (result.error) throw new Error('document-lookup-failed');
      return result.data;
    },
    open: async (_cid, path) => {
      const signed = await db.storage.from('company-documents').createSignedUrl(path, 60);
      if (signed.error || !signed.data?.signedUrl) throw new Error('document-link-failed');
      return fetch(signed.data.signedUrl, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    },
  });
}