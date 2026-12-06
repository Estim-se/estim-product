import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Server functions for manual attachments, run against a fake user client: the replace path, the clean-up of files that
// were not registered, and the library list offered on a draft. No network, no real Supabase.
type Handler = (opts: { data?: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    const api = { middleware: () => api, inputValidator: () => api, handler: (fn: Handler) => (opts: { data?: unknown; context?: unknown }) => fn(opts) };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

const T = '33333333-3333-4333-8333-333333333333', OLD = '66666666-6666-4666-8666-666666666666';
const SHA = 'a'.repeat(64);

function fakeDb(opts: { rpcError?: { code: string; message: string } | null; old?: { kind: string; file_path: string } | null; library?: unknown[] } = {}) {
  const removed: string[][] = [], rpcs: unknown[] = [];
  const db = {
    rpc: async (fn: string, args: unknown) => { rpcs.push([fn, args]); return { data: opts.rpcError ? null : { id: 'new' }, error: opts.rpcError ?? null }; },
    storage: { from: (bucket: string) => ({ remove: async (paths: string[]) => { removed.push([bucket, ...paths]); return { data: [], error: null }; } }) },
    from: (table: string) => {
      const q = {
        select: () => q, eq: () => q, order: () => q,
        maybeSingle: async () => ({ data: table === 'draft_attachments' ? opts.old ?? null : null, error: null }),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(table === 'company_documents' ? { data: opts.library ?? [], error: null } : { data: [], error: null }).then(resolve),
      };
      return q;
    },
  };
  return { db, removed, rpcs };
}
const upload = (extra: Record<string, unknown> = {}) => ({ threadId: T, path: `c1/${T}/r2/offert.pdf`, fileName: 'Offert.pdf', mime: 'application/pdf', size: 4, sha256: SHA, ...extra });

beforeEach(() => { vi.stubEnv('MANUAL_ATTACHMENTS', '1'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('confirmDraftUpload', () => {
  it('replaces in one call and only then removes the old uploaded file', async () => {
    const { confirmDraftUpload } = await import('@/lib/draft-attachments.functions');
    const f = fakeDb({ old: { kind: 'upload', file_path: `c1/${T}/r1/offert.pdf` } });
    await confirmDraftUpload({ data: upload({ replaceId: OLD }), context: { supabase: f.db } } as never);
    expect(f.rpcs).toEqual([['estim_add_draft_attachment', expect.objectContaining({ p_replace: OLD, p_sha256: SHA, p_path: `c1/${T}/r2/offert.pdf` })]]);
    expect(f.removed).toEqual([['draft-attachments', `c1/${T}/r1/offert.pdf`]]);
  });
  it('keeps a replaced library document in the library', async () => {
    const { confirmDraftUpload } = await import('@/lib/draft-attachments.functions');
    const f = fakeDb({ old: { kind: 'library', file_path: 'c1/a.pdf' } });
    await confirmDraftUpload({ data: upload({ replaceId: OLD }), context: { supabase: f.db } } as never);
    expect(f.removed).toEqual([]);
  });
  it('removes the new file and keeps the old one when the database refuses', async () => {
    const { confirmDraftUpload } = await import('@/lib/draft-attachments.functions');
    const f = fakeDb({ old: { kind: 'upload', file_path: `c1/${T}/r1/offert.pdf` }, rpcError: { code: '22023', message: 'duplicate' } });
    await expect(confirmDraftUpload({ data: upload({ replaceId: OLD }), context: { supabase: f.db } } as never)).rejects.toThrow('Filen är redan bifogad.');
    expect(f.removed).toEqual([['draft-attachments', `c1/${T}/r2/offert.pdf`]]);
  });
  it('does nothing in the database when the attachment to replace is gone', async () => {
    const { confirmDraftUpload } = await import('@/lib/draft-attachments.functions');
    const f = fakeDb({ old: null });
    await expect(confirmDraftUpload({ data: upload({ replaceId: OLD }), context: { supabase: f.db } } as never)).rejects.toThrow('finns inte längre');
    expect(f.rpcs).toEqual([]);
    expect(f.removed).toEqual([['draft-attachments', `c1/${T}/r2/offert.pdf`]]);
  });
});

describe('getDraftAttachments', () => {
  it('offers only library documents every channel can send', async () => {
    const { getDraftAttachments } = await import('@/lib/draft-attachments.functions');
    const f = fakeDb({ library: [
      { id: 'd1', name: 'Försäkring', file_name: 'a.pdf', file_path: 'c1/a.pdf' },
      { id: 'd2', name: 'Logga', file_name: 'logo.gif', file_path: 'c1/logo.gif' },
      { id: 'd3', name: 'Bild', file_name: '', file_path: 'c1/b.JPG' },
    ] });
    expect(await getDraftAttachments({ data: { threadId: T }, context: { supabase: f.db } } as never))
      .toEqual({ enabled: true, items: [], library: [{ id: 'd1', name: 'Försäkring' }, { id: 'd3', name: 'Bild' }] });
  });
  it('reads nothing while the flag is off', async () => {
    vi.stubEnv('MANUAL_ATTACHMENTS', '');
    const { getDraftAttachments } = await import('@/lib/draft-attachments.functions');
    const f = fakeDb();
    expect(await getDraftAttachments({ data: { threadId: T }, context: { supabase: f.db } } as never)).toEqual({ enabled: false });
  });
});
