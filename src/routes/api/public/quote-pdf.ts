import { createFileRoute } from '@tanstack/react-router';

/** Public PDF download for a locked sent_quotes snapshot (/offert/$token, flag QUOTE_PORTAL). */
export const Route = createFileRoute('/api/public/quote-pdf')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { quotePortalEnabled } = await import('@/lib/quote-portal-flag.server');
        if (!quotePortalEnabled()) return new Response('Not found', { status: 404 });
        const url = new URL(request.url);
        const token = (url.searchParams.get('token') ?? '').trim();
        const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
        const { downloadPortalQuotePdf } = await import('@/lib/quote-portal.server');
        const res = await downloadPortalQuotePdf(supabaseAdmin, token);
        if (!res.ok) return new Response('Not found', { status: res.status });
        const safeName = res.filename.replace(/["\\\r\n]/g, '');
        return new Response(Buffer.from(res.bytes), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${safeName}"`,
            'Cache-Control': 'no-store',
            'X-Robots-Tag': 'noindex, nofollow',
            'Referrer-Policy': 'no-referrer',
          },
        });
      },
    },
  },
});
