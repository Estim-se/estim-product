// Authenticated server functions for optional company quote profile (company_quote_settings)
// and opening a sent quote PDF snapshot from Inbox (M2, flag QUOTE_DELIVERY, off by default).
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import { quoteDeliveryEnabled } from './quote-delivery-flag.server';
import { QUOTE_PDF_BUCKET } from './quote-delivery.server';
import type { QuoteProfileSettings } from './quote-delivery-flag';

const missingTable = (code: unknown) => code === '42P01' || code === 'PGRST205';

const EMPTY_PROFILE: QuoteProfileSettings = {
  org_nr: null,
  phone: null,
  address: null,
  validity_days: 30,
  terms_text: null,
};

type DynamicDb = {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: unknown) => {
        eq: (col: string, val: unknown) => {
          maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: { code?: string } | null }>;
        };
        maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: { code?: string } | null }>;
      };
    };
    upsert: (row: Record<string, unknown>, opts?: { onConflict?: string }) => {
      select: (cols: string) => {
        single: () => Promise<{ data: Record<string, unknown> | null; error: { code?: string } | null }>;
      };
    };
  };
};

const optTrim = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v && v.length > 0 ? v : null));

const saveSchema = z.object({
  org_nr: optTrim(30),
  phone: optTrim(40),
  address: optTrim(300),
  validity_days: z.coerce.number().int().min(1).max(365).default(30),
  terms_text: optTrim(2000),
});

export const getQuoteProfileSettings = createServerFn({ method: 'GET' })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ enabled: boolean; profile: QuoteProfileSettings }> => {
    if (!quoteDeliveryEnabled()) return { enabled: false, profile: EMPTY_PROFILE };
    const member = await context.supabase.from('company_members').select('company_id').eq('user_id', context.userId).maybeSingle();
    if (!member.data) return { enabled: true, profile: EMPTY_PROFILE };
    const dyn = context.supabase as unknown as DynamicDb;
    const row = await dyn
      .from('company_quote_settings')
      .select('org_nr,phone,address,validity_days,terms_text')
      .eq('company_id', member.data.company_id)
      .maybeSingle();
    if (row.error) {
      if (missingTable(row.error.code)) return { enabled: true, profile: EMPTY_PROFILE };
      throw new Error('Offertprofilen kunde inte läsas.');
    }
    const d = row.data;
    return {
      enabled: true,
      profile: d
        ? {
            org_nr: typeof d['org_nr'] === 'string' ? d['org_nr'] : null,
            phone: typeof d['phone'] === 'string' ? d['phone'] : null,
            address: typeof d['address'] === 'string' ? d['address'] : null,
            validity_days: typeof d['validity_days'] === 'number' ? d['validity_days'] : 30,
            terms_text: typeof d['terms_text'] === 'string' ? d['terms_text'] : null,
          }
        : EMPTY_PROFILE,
    };
  });

export const saveQuoteProfileSettings = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return saveSchema.parse(v);
  })
  .handler(async ({ data, context }): Promise<{ ok: true; profile: QuoteProfileSettings }> => {
    if (!quoteDeliveryEnabled()) throw new Error('Offertleverans är inte aktiverad.');
    const member = await context.supabase
      .from('company_members')
      .select('company_id,role')
      .eq('user_id', context.userId)
      .maybeSingle();
    if (!member.data || member.data.role !== 'ägare') {
      throw new Error('Endast företagets ägare kan ändra offertprofilen.');
    }
    const dyn = context.supabase as unknown as DynamicDb;
    const saved = await dyn
      .from('company_quote_settings')
      .upsert(
        {
          company_id: member.data.company_id,
          org_nr: data.org_nr,
          phone: data.phone,
          address: data.address,
          validity_days: data.validity_days,
          terms_text: data.terms_text,
        },
        { onConflict: 'company_id' },
      )
      .select('org_nr,phone,address,validity_days,terms_text')
      .single();
    if (saved.error || !saved.data) {
      throw new Error('Offertprofilen kunde inte sparas. Försök igen.');
    }
    const d = saved.data;
    return {
      ok: true,
      profile: {
        org_nr: typeof d['org_nr'] === 'string' ? d['org_nr'] : null,
        phone: typeof d['phone'] === 'string' ? d['phone'] : null,
        address: typeof d['address'] === 'string' ? d['address'] : null,
        validity_days: typeof d['validity_days'] === 'number' ? d['validity_days'] : 30,
        terms_text: typeof d['terms_text'] === 'string' ? d['terms_text'] : null,
      },
    };
  });

/** Returns a short-lived signed download URL for a sent quote PDF belonging to the signed-in user's company. */
export const openSentQuotePdf = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    assertBoundedInput(v);
    return z.object({ messageId: z.string().uuid() }).parse(v);
  })
  .handler(async ({ data, context }): Promise<{ url: string | null }> => {
    if (!quoteDeliveryEnabled()) return { url: null };
    const member = await context.supabase.from('company_members').select('company_id').eq('user_id', context.userId).maybeSingle();
    if (!member.data) return { url: null };
    const dyn = context.supabase as unknown as DynamicDb;
    const sq = await dyn
      .from('sent_quotes')
      .select('pdf_path,accepted_pdf_path')
      .eq('message_id', data.messageId)
      .eq('company_id', member.data.company_id)
      .maybeSingle();
    if (sq.error) {
      if (missingTable(sq.error.code)) return { url: null };
      throw new Error('Offert-PDF:en kunde inte hämtas.');
    }
    const path =
      (typeof sq.data?.['accepted_pdf_path'] === 'string' && sq.data['accepted_pdf_path']) ||
      (typeof sq.data?.['pdf_path'] === 'string' && sq.data['pdf_path']) ||
      null;
    if (!path || !path.startsWith(`${member.data.company_id}/`)) return { url: null };
    const signed = await context.supabase.storage.from(QUOTE_PDF_BUCKET).createSignedUrl(path, 120);
    if (signed.error || !signed.data?.signedUrl) throw new Error('Offert-PDF:ens länk kunde inte skapas.');
    return { url: signed.data.signedUrl };
  });
