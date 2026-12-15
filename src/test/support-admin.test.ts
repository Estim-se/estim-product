// Admin Support Mode, phase 3: the change rules (src/lib/support/support-admin-rules.ts) and the server side of the
// editors (support-admin.server.ts) against a fake service-role client. Reads are scoped to the target company and
// never return storage paths; every change is one named database function with the admin's real id; refusals map to
// support refusals; uploads go only to <company>/support/ and are removed again when a check or the registration
// fails; a removed document's file is deleted only at the company's own path. Synthetic; no network.
import { describe, expect, it } from 'vitest';
import {
  adminRefusal,
  diffChanges,
  documentWarning,
  documentsAttached,
  parseChanges,
  parseConfirmRequest,
  parseUploadRequest,
  supportAdminPossible,
  COMPANY_FIELDS,
  MOMENT_FIELDS,
} from '@/lib/support/support-admin-rules';
import {
  confirmSupportDocument,
  prepareSupportDocument,
  readSupportAdmin,
  removeSupportDocument,
  saveSupportCompany,
  saveSupportMoment,
} from '@/lib/support/support-admin.server';
import { newUploadId } from '@/lib/onboarding';
import { supportDenyCode } from '@/lib/support/support-rules';

const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';
const ADMIN = '00000000-0000-4000-8000-000000000001';
const DOC = '00000000-0000-4000-8000-0000000000d1';
const NOW = Date.parse('2026-12-15T12:00:00Z');
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0, 0, 0, 0, 0, 0, 0, 0]);
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

type Call = { table: string; columns?: string; filters: [string, unknown][] };
type Answer = { data?: unknown; error?: { code?: string; message?: string } | null };
type Rpc = { name: string; args: Record<string, unknown> };
type StorageCall = { bucket: string; op: string; args: unknown[] };

function fakeDb(opts: {
  tables?: Record<string, Answer>;
  rpc?: (call: Rpc) => Answer;
  storage?: { list?: Answer; download?: Answer; signed?: Answer };
} = {}) {
  const calls: Call[] = [];
  const rpcs: Rpc[] = [];
  const storage: StorageCall[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, filters: [] };
      calls.push(call);
      const result = () => { const a = opts.tables?.[table] ?? { data: [] }; return { data: a.data ?? null, error: a.error ?? null }; };
      const q: Record<string, unknown> = {
        select(columns: string) { call.columns = columns; return q; },
        eq(column: string, value: unknown) { call.filters.push([column, value]); return q; },
        like(column: string, value: unknown) { call.filters.push([`${column}~`, value]); return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle: async () => result(),
        insert() { throw new Error('write: insert'); },
        update() { throw new Error('write: update'); },
        delete() { throw new Error('write: delete'); },
        upsert() { throw new Error('write: upsert'); },
        then(resolve: (v: unknown) => void, reject: (e: unknown) => void) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      const call = { name, args };
      rpcs.push(call);
      const a = opts.rpc?.(call) ?? { data: null };
      return { data: a.data ?? null, error: a.error ?? null };
    },
    storage: {
      from(bucket: string) {
        const op = (name: string, answer?: Answer) => async (...args: unknown[]) => {
          storage.push({ bucket, op: name, args });
          return { data: answer?.data ?? null, error: answer?.error ?? null };
        };
        return {
          list: op('list', opts.storage?.list ?? { data: [] }),
          download: op('download', opts.storage?.download),
          remove: op('remove', { data: [] }),
          createSignedUploadUrl: op('createSignedUploadUrl', opts.storage?.signed ?? { data: { signedUrl: 'https://storage.example.test/upload?token=t', token: 't' } }),
        };
      },
    },
  };
  return { db: db as never, calls, rpcs, storage };
}
const code = async (p: Promise<unknown>) => { try { await p; return 'passed'; } catch (e) { return supportDenyCode(e) ?? String(e); } };

describe('support admin rules', () => {
  it('is off unless SUPPORT_ADMIN is live or in test mode with test companies', () => {
    expect(supportAdminPossible({})).toBe(false);
    expect(supportAdminPossible({ SUPPORT_ADMIN: 'off', TEST_COMPANY: 'true' })).toBe(false);
    expect(supportAdminPossible({ SUPPORT_ADMIN: 'test', TEST_COMPANY: 'true' })).toBe(true);
    expect(supportAdminPossible({ SUPPORT_ADMIN: 'live' })).toBe(true);
  });

  it('accepts only known fields with scalar values and the value the admin saw', () => {
    expect(parseChanges({ name: { from: 'A', to: 'B' } }, COMPANY_FIELDS)).toEqual({ name: { from: 'A', to: 'B' } });
    expect(parseChanges({ name: { to: 'Ny' }, unit: { to: 'st' } }, MOMENT_FIELDS, true)).toEqual({ name: { to: 'Ny' }, unit: { to: 'st' } });
    for (const bad of [null, [], {}, { name: { to: 'B' } }, { settings: { from: [], to: [] } }, { whatsapp_auto_reply: { from: false, to: true } },
      { name: { from: 'A', to: { nested: true } } }, { name: { from: 'A', to: 'x'.repeat(2001) } }, { hourly_rate_ex_vat: { from: 1, to: Infinity } }]) {
      expect(() => parseChanges(bad, COMPANY_FIELDS), JSON.stringify(bad)).toThrow(/support:invalid/);
    }
    expect(() => parseChanges({ name: { from: 'A', to: 'B' } }, MOMENT_FIELDS, true)).toThrow(/support:invalid/);
  });

  it('sends only the fields that changed, with what was loaded', () => {
    const loaded = { name: 'A', signature: 's', reply_to_email: null, hourly_rate_ex_vat: 650, travel_fee: 450 };
    expect(diffChanges(loaded, { ...loaded, hourly_rate_ex_vat: 700 }, COMPANY_FIELDS)).toEqual({ hourly_rate_ex_vat: { from: 650, to: 700 } });
    expect(diffChanges(loaded, loaded, COMPANY_FIELDS)).toEqual({});
  });

  it('warns before a document is added while the AI may attach documents', () => {
    expect(documentsAttached([true, true, false, true, true, true, true])).toEqual({ whatsapp: true, email: true });
    expect(documentsAttached([true, true, false, false, true, true, true, true])).toEqual({ whatsapp: false, email: true });
    expect(documentWarning({ whatsapp: false, email: false })).toBeNull();
    expect(documentWarning({ whatsapp: true, email: true })).toMatch(/e-post och WhatsApp.*framtida svar/);
  });

  it('maps database refusals to support refusals', () => {
    expect(adminRefusal('support_admin:stale')).toBe('stale');
    expect(adminRefusal('support_admin:owner_only')).toBe('owner_only');
    expect(adminRefusal('support_admin:no_session')).toBe('no_session');
    expect(adminRefusal('support_admin:not_found')).toBe('invalid');
    expect(adminRefusal('duplicate key value')).toBe('save_failed');
    expect(adminRefusal(undefined)).toBe('save_failed');
  });

  it('parses upload requests strictly', () => {
    expect(parseUploadRequest({ fileName: 'a.pdf', type: 'application/pdf', size: 10, docType: 'fskatt' })).toEqual({ fileName: 'a.pdf', type: 'application/pdf', size: 10, docType: 'fskatt' });
    expect(() => parseUploadRequest({ fileName: 'a.pdf', type: 'application/pdf', size: 0, docType: 'fskatt' })).toThrow(/support:invalid/);
    expect(() => parseUploadRequest({ fileName: 'a.pdf', type: 'application/pdf', size: 10, docType: 'hemligt' })).toThrow(/support:invalid/);
    expect(() => parseConfirmRequest({ uploadId: 'x', fileName: 'a.pdf', name: 'A', docType: 'ovrigt' })).toThrow(/support:invalid/);
  });
});

describe('readSupportAdmin', () => {
  it('reads the target company only, without file paths, and marks the editors ready when the record exists', async () => {
    const { db, calls } = fakeDb({ tables: {
      companies: { data: { id: C1, name: 'Ett AB', signature: '', reply_to_email: null, hourly_rate_ex_vat: '650', travel_fee: 450, settings: [true, true, false, true] } },
      moments: { data: [
        { id: 'm1', company_id: C1, name: 'Byta uttag', unit: 'st', hours_per_unit: '0.5', material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active: true },
        { id: 'm2', company_id: C2, name: 'Annat företag', unit: 'st', hours_per_unit: 1, material_per_unit_ex_vat: 1, role: 'x', rot_eligible: true, active: true },
      ] },
      company_documents: { data: [{ id: DOC, company_id: C1, name: 'F-skatt', doc_type: 'fskatt', description: '', file_name: 'f.pdf', uploaded_at: '2026-12-01T00:00:00Z' }] },
      support_change_events: { data: [{ company_id: C1, actor: ADMIN, operation: 'company', fields: ['name'], created_at: '2026-12-15T11:00:00Z' }] },
    } });
    const admin = await readSupportAdmin(db, C1, ADMIN, () => new Date(NOW));
    for (const call of calls) {
      expect(call.filters, call.table).toContainEqual([call.table === 'companies' ? 'id' : 'company_id', C1]);
      expect(call.columns, call.table).not.toMatch(/file_path|\*|inbound_address|actor_id/);
    }
    expect(admin.ready).toBe(true);
    expect(admin.company).toEqual({ name: 'Ett AB', signature: '', reply_to_email: null, hourly_rate_ex_vat: 650, travel_fee: 450 });
    expect(admin.moments.map(m => m.id)).toEqual(['m1']);
    expect(admin.moments[0]!.hours_per_unit).toBe(0.5);
    expect(admin.documents[0]).not.toHaveProperty('file_path');
    expect(admin.documentsAttached).toEqual({ whatsapp: true, email: true });
    expect(admin.changes).toEqual([{ operation: 'company', fields: ['name'], createdAt: '2026-12-15T11:00:00Z', byMe: true }]);
    expect(JSON.stringify(admin)).not.toContain(ADMIN);
  });

  it('is not ready before the SQL is applied, and refuses another company or a failed read', async () => {
    const base = { companies: { data: { id: C1, name: 'Ett AB', signature: '', reply_to_email: null, hourly_rate_ex_vat: 650, travel_fee: 450, settings: [] } } };
    expect((await readSupportAdmin(fakeDb({ tables: { ...base, support_change_events: { error: { code: '42P01' } } } }).db, C1, ADMIN)).ready).toBe(false);
    expect(await code(readSupportAdmin(fakeDb({ tables: { companies: { data: { id: C2 } } } }).db, C1, ADMIN))).toBe('no_company');
    expect(await code(readSupportAdmin(fakeDb({ tables: { ...base, moments: { error: { code: '57014' } } } }).db, C1, ADMIN))).toBe('read_failed');
  });
});

describe('changes', () => {
  it('go through the named function with the admin\'s real id and the target company', async () => {
    const { db, rpcs } = fakeDb({ rpc: ({ name }) => name === 'estim_support_save_moment' ? { data: 'm9' } : { data: null } });
    await saveSupportCompany(db, ADMIN, C1, { hourly_rate_ex_vat: { from: 650, to: 700 } });
    expect(await saveSupportMoment(db, ADMIN, C1, null, { name: { to: 'X' } })).toBe('m9');
    expect(rpcs).toEqual([
      { name: 'estim_support_save_company', args: { p_actor: ADMIN, p_company: C1, p_changes: { hourly_rate_ex_vat: { from: 650, to: 700 } } } },
      { name: 'estim_support_save_moment', args: { p_actor: ADMIN, p_company: C1, p_moment: null, p_changes: { name: { to: 'X' } } } },
    ]);
  });

  it('turn database refusals into support refusals and never succeed without the SQL', async () => {
    const stale = fakeDb({ rpc: () => ({ error: { code: '40001', message: 'support_admin:stale' } }) });
    expect(await code(saveSupportCompany(stale.db, ADMIN, C1, { name: { from: 'A', to: 'B' } }))).toBe('stale');
    const missing = fakeDb({ rpc: () => ({ error: { code: 'PGRST202', message: 'Could not find the function' } }) });
    expect(await code(saveSupportCompany(missing.db, ADMIN, C1, { name: { from: 'A', to: 'B' } }))).toBe('save_failed');
    const session = fakeDb({ rpc: () => ({ error: { code: '42501', message: 'support_admin:no_session' } }) });
    expect(await code(saveSupportMoment(session.db, ADMIN, C1, null, { name: { to: 'X' } }))).toBe('no_session');
  });

  it('remove a document\'s file only at the path the database returned for this company', async () => {
    const own = fakeDb({ rpc: () => ({ data: `${C1}/support/x-f.pdf` }) });
    await removeSupportDocument(own.db, ADMIN, C1, DOC);
    expect(own.rpcs[0]).toEqual({ name: 'estim_support_remove_document', args: { p_actor: ADMIN, p_company: C1, p_document: DOC } });
    expect(own.storage).toEqual([{ bucket: 'company-documents', op: 'remove', args: [[`${C1}/support/x-f.pdf`]] }]);
    const foreign = fakeDb({ rpc: () => ({ data: `${C2}/x.pdf` }) });
    await removeSupportDocument(foreign.db, ADMIN, C1, DOC);
    expect(foreign.storage).toEqual([]);
    const refused = fakeDb({ rpc: () => ({ error: { message: 'support_admin:not_found' } }) });
    expect(await code(removeSupportDocument(refused.db, ADMIN, C1, DOC))).toBe('invalid');
    expect(refused.storage).toEqual([]);
  });
});

describe('document uploads', () => {
  const upload = { fileName: 'Försäkring 2027.pdf', type: 'application/pdf', size: 2048, docType: 'forsakring' as const };

  it('prepare a signed link into <company>/support/ and sweep only stale unregistered uploads there', async () => {
    const old = newUploadId(NOW - 60 * 60_000), fresh = newUploadId(NOW - 60_000), kept = newUploadId(NOW - 60 * 60_000);
    const { db, storage, calls } = fakeDb({
      tables: { company_documents: { data: [{ company_id: C1, file_path: `${C1}/support/${kept}-k.pdf` }] } },
      storage: { list: { data: [{ name: `${old}-a.pdf` }, { name: `${fresh}-b.pdf` }, { name: `${kept}-k.pdf` }, { name: 'not-an-upload.pdf' }] } },
    });
    const ticket = await prepareSupportDocument(db, C1, upload, NOW);
    expect(ticket.signedUrl).toBe('https://storage.example.test/upload?token=t');
    expect(storage.every(s => s.bucket === 'company-documents')).toBe(true);
    expect(storage.find(s => s.op === 'remove')!.args).toEqual([[`${C1}/support/${old}-a.pdf`]]);
    const signed = storage.find(s => s.op === 'createSignedUploadUrl')!;
    expect(String(signed.args[0])).toMatch(new RegExp(`^${C1}/support/${ticket.uploadId}-[A-Za-z0-9_.-]+\\.pdf$`));
    expect(calls.find(c => c.table === 'company_documents')!.filters).toContainEqual(['company_id', C1]);
  });

  it('refuse a file type or size the library does not take before anything is stored', async () => {
    const { db, storage } = fakeDb();
    expect(await code(prepareSupportDocument(db, C1, { ...upload, type: 'application/x-msdownload' }, NOW))).toBe('invalid');
    expect(await code(prepareSupportDocument(db, C1, { ...upload, size: 11 * 1024 * 1024 }, NOW))).toBe('invalid');
    expect(storage).toEqual([]);
  });

  const confirm = (uploadId: string) => ({ uploadId, fileName: 'f.pdf', name: 'Försäkring', docType: 'forsakring' as const, description: '' });
  const stored = (uploadId: string, bytes: Uint8Array, size = bytes.byteLength) => ({
    list: { data: [{ name: `${uploadId}-f.pdf`, metadata: { size } }] },
    // The shape the onboarding tests use; a jsdom Blob has no arrayBuffer().
    download: { data: { arrayBuffer: async () => bytes.slice().buffer } },
  });

  it('register a checked PDF through the named function', async () => {
    const id = newUploadId(NOW - 60_000);
    const { db, rpcs, storage } = fakeDb({ storage: stored(id, PDF), rpc: () => ({ data: DOC }) });
    expect(await confirmSupportDocument(db, ADMIN, C1, confirm(id), NOW)).toBe(DOC);
    expect(rpcs).toEqual([{ name: 'estim_support_add_document', args: {
      p_actor: ADMIN, p_company: C1, p_name: 'Försäkring', p_doc_type: 'forsakring', p_description: '', p_file_path: `${C1}/support/${id}-f.pdf`, p_file_name: 'f.pdf',
    } }]);
    expect(storage.some(s => s.op === 'remove')).toBe(false);
  });

  it('remove the file again when it is expired, not a PDF or image, or the registration fails', async () => {
    const expired = newUploadId(NOW - 11 * 60_000);
    let f = fakeDb({ storage: stored(expired, PDF) });
    expect(await code(confirmSupportDocument(f.db, ADMIN, C1, confirm(expired), NOW))).toBe('upload_failed');
    expect(f.storage.filter(s => s.op === 'remove').map(s => s.args)).toEqual([[[`${C1}/support/${expired}-f.pdf`]]]);
    expect(f.rpcs).toEqual([]);

    const id = newUploadId(NOW - 60_000);
    f = fakeDb({ storage: stored(id, EXE) });
    expect(await code(confirmSupportDocument(f.db, ADMIN, C1, confirm(id), NOW))).toBe('invalid');
    expect(f.storage.some(s => s.op === 'remove')).toBe(true);
    expect(f.rpcs).toEqual([]);

    f = fakeDb({ storage: stored(id, PDF), rpc: () => ({ error: { code: '42501', message: 'support_admin:no_session' } }) });
    expect(await code(confirmSupportDocument(f.db, ADMIN, C1, confirm(id), NOW))).toBe('no_session');
    expect(f.storage.some(s => s.op === 'remove')).toBe(true);
  });

  it('refuse an upload that is not there', async () => {
    const id = newUploadId(NOW - 60_000);
    const { db, rpcs } = fakeDb({ storage: { list: { data: [] } } });
    expect(await code(confirmSupportDocument(db, ADMIN, C1, confirm(id), NOW))).toBe('upload_failed');
    expect(rpcs).toEqual([]);
  });
});
