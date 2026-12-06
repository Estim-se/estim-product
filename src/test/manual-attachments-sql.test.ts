// Real PostgreSQL (PGlite) checks of docs/inbox/manual-attachments.sql (flag MANUAL_ATTACHMENTS) on a minimal copy of
// the affected schema, with the live estim_prepare_send. Run twice to prove the file can be applied again.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const sql = readFileSync(resolve(root, 'docs/inbox/manual-attachments.sql'), 'utf8');
// estim_prepare_send as it is live (migration 20261119102557), so the move trigger is proven on the real send path.
const prepareSend = readFileSync(resolve(root, 'supabase/migrations/20261119102557_fa34cfea-8f53-4a4a-9ad3-0849b60c566e.sql'), 'utf8')
  .replace(/\r\n/g, '\n').split('\n').slice(40, 48).join('\n');

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(), bucket_id text, name text, created_at timestamptz DEFAULT now());
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name, '/') $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, settings jsonb DEFAULT '[]');
CREATE TABLE public.company_members(user_id uuid, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, UNIQUE(company_id,id));
CREATE TABLE public.drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid UNIQUE, channel text, text text, attachments jsonb NOT NULL DEFAULT '[]', document_ids jsonb NOT NULL DEFAULT '[]', needs_review boolean NOT NULL DEFAULT false, edited boolean NOT NULL DEFAULT false, warnings jsonb NOT NULL DEFAULT '[]', updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE);
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, "from" text, channel text, text text, attachments jsonb DEFAULT '[]', document_ids jsonb NOT NULL DEFAULT '[]', approved_by uuid, delivery_status text NOT NULL DEFAULT 'sent', created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.audit_log(id uuid DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text, "after" jsonb);
CREATE TABLE public.company_documents(id uuid PRIMARY KEY, company_id uuid, name text, doc_type text, description text, file_path text, file_name text);
GRANT USAGE ON SCHEMA public, storage, auth TO authenticated;
GRANT SELECT, INSERT, DELETE ON storage.objects TO authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT INSERT ON public.messages, public.audit_log TO authenticated;
`;

const C = '11111111-1111-4111-8111-111111111111', U = '22222222-2222-4222-8222-222222222222', T = '33333333-3333-4333-8333-333333333333';
const OC = '99999999-9999-4999-8999-999999999999', OT = '88888888-8888-4888-8888-888888888888';
const T2 = '44444444-4444-4444-8444-444444444444', T3 = '55555555-5555-4555-8555-555555555555';
const D1 = 'aaaaaaaa-0000-4000-8000-000000000001', GIF = 'aaaaaaaa-0000-4000-8000-000000000002', OD = 'aaaaaaaa-0000-4000-8000-000000000009';
const H1 = 'a'.repeat(64), H2 = 'b'.repeat(64), H3 = 'c'.repeat(64);

let db: PGlite;
const err = async (query: string, params: unknown[] = []) => {
  try { await db.query(query, params); return 'ok'; } catch (e) { return (e as Error).message; }
};
const add = (thread: string, doc: string | null, path: string | null, name: string | null, mime: string | null, size: number | null, sha: string | null, replace: string | null = null) =>
  db.query<{ id: string; kind: string; file_name: string; mime: string }>('SELECT * FROM public.estim_add_draft_attachment($1,$2,$3,$4,$5,$6,$7,$8)', [thread, doc, path, name, mime, size, sha, replace]);
const addErr = async (...args: Parameters<typeof add>) => { try { await add(...args); return 'ok'; } catch (e) { return (e as Error).message; } };
const object = (name: string, age = '0 seconds') => db.exec(`INSERT INTO storage.objects(bucket_id,name,created_at) VALUES ('draft-attachments','${name}', now() - interval '${age}')`);
const count = async (query: string, params: unknown[] = []) => (await db.query<{ n: number }>(query, params)).rows[0]!.n;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(prepareSend);
  await db.exec(sql); await db.exec(sql);
  await db.exec(`INSERT INTO companies VALUES ('${C}'),('${OC}'); INSERT INTO company_members VALUES ('${U}','${C}','owner');
    INSERT INTO threads VALUES ('${T}','${C}'),('${OT}','${OC}'),('${T2}','${C}'),('${T3}','${C}');
    INSERT INTO company_documents VALUES ('${D1}','${C}','Försäkring','f','b','${C}/a.pdf','a.pdf'),('${GIF}','${C}','Logga','f','b','${C}/logo.gif','logo.gif'),('${OD}','${OC}','Annat','x','b','${OC}/x.pdf','x.pdf');
    INSERT INTO drafts(company_id,thread_id,channel,text) VALUES ('${C}','${T}','email','Hej med bilaga');`);
  await db.exec(`SET t.uid='${U}'`);
}, 60_000);

describe('manual attachments SQL', () => {
  const p1 = `${C}/${T}/r1/offert.pdf`;

  it('lets a person upload only into their own company folder and add only through the function', async () => {
    expect(await addErr(T, null, p1, 'Offert.pdf', 'application/pdf', 1000, H1)).toContain('file_missing');
    await db.exec('SET ROLE authenticated');
    expect(await err(`INSERT INTO storage.objects(bucket_id,name) VALUES ('draft-attachments','${p1}')`)).toBe('ok');
    expect(await err(`INSERT INTO storage.objects(bucket_id,name) VALUES ('draft-attachments','${OC}/${OT}/r/x.pdf')`)).toContain('row-level security');
    expect(await err(`INSERT INTO draft_attachments(company_id,thread_id,kind,file_path,file_name,mime,size_bytes,content_sha256) VALUES ('${C}','${T}','upload','${p1}','x','application/pdf',1,'${H1}')`)).toContain('permission denied');
    expect(await err('SELECT * FROM estim_draft_attachment_cleanup()')).toContain('permission denied');
    await db.exec('RESET ROLE');
    expect((await add(T, null, p1, 'Offert.pdf', 'application/pdf', 1000, H1)).rows[0]).toMatchObject({ kind: 'upload', file_name: 'Offert.pdf' });
  });

  it('refuses the same content twice, keeps both under a new name and replaces in one step', async () => {
    const p3 = `${C}/${T}/r3/offert.pdf`, p4 = `${C}/${T}/r4/offert.pdf`;
    await object(p3); await object(p4);
    expect(await addErr(T, null, p3, 'Annat namn.pdf', 'application/pdf', 1000, H1)).toContain('duplicate');
    expect(await addErr(T, null, p3, 'x.pdf', 'application/pdf', 1000, null)).toContain('invalid_file');
    const kept = (await add(T, null, p3, ' Offert (1).pdf ', 'application/pdf', 1000, H2)).rows[0]!;
    expect(kept.file_name).toBe('Offert (1).pdf');
    expect(await addErr(OT, D1, null, null, null, null, null, kept.id)).toContain('not_allowed');
    expect((await add(T, null, p4, 'Offert (1).pdf', 'application/pdf', 1000, H3, kept.id)).rows[0]!.file_name).toBe('Offert (1).pdf');
    expect(await count(`SELECT count(*)::int n FROM draft_attachments WHERE id=$1`, [kept.id])).toBe(0);
    await db.exec(`DELETE FROM draft_attachments WHERE file_path='${p4}'`);
  });

  it('adds sendable library documents of the own company only, and refuses wrong paths, types and sizes', async () => {
    expect((await add(T, D1, null, null, null, null, null)).rows[0]).toMatchObject({ kind: 'library', file_name: 'Försäkring', mime: 'application/pdf' });
    expect(await addErr(T, GIF, null, null, null, null, null)).toContain('invalid_file');
    expect(await addErr(T, OD, null, null, null, null, null)).toContain('not_allowed');
    expect(await addErr(OT, D1, null, null, null, null, null)).toContain('not_allowed');
    expect(await addErr(T, null, `${OC}/${OT}/r/x.pdf`, 'x.pdf', 'application/pdf', 10, H2)).toContain('invalid_file');
    expect(await addErr(T, null, p1, 'x.exe', 'application/x-msdownload', 10, H2)).toContain('invalid_file');
    await object(`${C}/${T}/r2/big.pdf`);
    expect(await addErr(T, null, `${C}/${T}/r2/big.pdf`, 'big.pdf', 'application/pdf', 10485000, H3)).toContain('too_large');
  });

  it("moves the draft's attachments to the person's approved reply, never to an automatic one", async () => {
    const mid = (await db.query<{ mid: string }>(`SELECT public.estim_prepare_send('${T}') mid`)).rows[0]!.mid;
    expect((await db.query(`SELECT kind, file_name, state, content_sha256 IS NOT NULL AS hash FROM message_attachments WHERE message_id=$1 ORDER BY created_at`, [mid])).rows)
      .toEqual([{ kind: 'upload', file_name: 'Offert.pdf', state: 'reserved', hash: true }, { kind: 'library', file_name: 'Försäkring', state: 'reserved', hash: false }]);
    expect(await count('SELECT count(*)::int n FROM draft_attachments')).toBe(0);
    await db.exec('RESET t.uid');
    const ai = await db.query<{ id: string }>(`INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status) VALUES ('${C}','${T}','ai','email','Hej med bilaga','sending') RETURNING id`);
    expect(await count('SELECT count(*)::int n FROM message_attachments WHERE message_id=$1', [ai.rows[0]!.id])).toBe(0);
    await db.exec(`SET t.uid='${U}'`);
  });

  it('sent attachments follow their message; a merged-away draft keeps its own attachments, which go with it', async () => {
    const mid = (await db.query<{ id: string }>(`SELECT message_id id FROM message_attachments LIMIT 1`)).rows[0]!.id;
    await db.exec(`INSERT INTO drafts(company_id,thread_id,channel,text) VALUES ('${C}','${T2}','email','Utkast 2');
      INSERT INTO messages(company_id,thread_id,"from",channel,text) VALUES ('${C}','${T2}','kund','email','fråga');
      INSERT INTO draft_attachments(company_id,thread_id,kind,file_path,file_name,mime,size_bytes,content_sha256) VALUES ('${C}','${T2}','upload','${C}/${T2}/r/u.pdf','u.pdf','application/pdf',5,'${'d'.repeat(64)}');`);
    await object(`${C}/${T2}/r/u.pdf`, '2 days');
    // estim_merge_email_thread: messages move, the source draft and conversation are deleted.
    await db.exec(`UPDATE messages SET thread_id='${T}' WHERE thread_id='${T2}'; DELETE FROM drafts WHERE thread_id='${T2}'; DELETE FROM threads WHERE id='${T2}'`);
    expect(await count(`SELECT count(*)::int n FROM draft_attachments WHERE thread_id='${T}'`)).toBe(0);
    expect(await count(`SELECT count(*)::int n FROM draft_attachments`)).toBe(0);
    // "Flytta till nytt ärende": the sent message's attachments follow it.
    await db.exec(`UPDATE messages SET thread_id='${T3}' WHERE id='${mid}'`);
    expect(await count(`SELECT count(*)::int n FROM message_attachments WHERE message_id=$1 AND thread_id='${T3}'`, [mid])).toBe(2);
  });

  it('cleans up only old unreferenced files and attachments of drafts nobody touched for 30 days', async () => {
    const fresh = `${C}/${T}/new/fresh.pdf`, active = `${C}/${T}/active/a.pdf`, stale = `${C}/${T3}/stale/s.pdf`;
    await db.exec(`UPDATE storage.objects SET created_at = now() - interval '40 days'`);
    await object(fresh);
    // A draft still being worked on keeps its old attachment; an untouched one loses it.
    await db.exec(`INSERT INTO drafts(company_id,thread_id,channel,text,updated_at) VALUES ('${C}','${T3}','email','Gammalt', now() - interval '40 days');
      UPDATE drafts SET updated_at = now() WHERE thread_id='${T}';
      INSERT INTO draft_attachments(company_id,thread_id,kind,file_path,file_name,mime,size_bytes,content_sha256,created_at) VALUES
        ('${C}','${T}','upload','${active}','a.pdf','application/pdf',5,'${'e'.repeat(64)}', now() - interval '40 days'),
        ('${C}','${T3}','upload','${stale}','s.pdf','application/pdf',5,'${'f'.repeat(64)}', now() - interval '40 days');`);
    await object(active, '40 days'); await object(stale, '40 days');
    const paths = (await db.query<{ path: string }>('SELECT path FROM estim_draft_attachment_cleanup() ORDER BY 1')).rows.map(r => r.path.slice(C.length + 1));
    expect(paths).toEqual([`${T}/r2/big.pdf`, `${T}/r3/offert.pdf`, `${T}/r4/offert.pdf`, `${T2}/r/u.pdf`, `${T3}/stale/s.pdf`]);
    expect((await db.query<{ file_path: string }>('SELECT file_path FROM draft_attachments')).rows.map(r => r.file_path)).toEqual([active]);
  });
});
