// Real PostgreSQL (PGlite) checks of docs/quotes/quote-delivery.sql on a minimal copy of the affected schema
// with live estim_prepare_send. Run twice to prove the file is idempotent.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const sql = readFileSync(resolve(root, 'docs/quotes/quote-delivery.sql'), 'utf8');
const prepareSend = readFileSync(
  resolve(root, 'supabase/migrations/20261119102557_fa34cfea-8f53-4a4a-9ad3-0849b60c566e.sql'),
  'utf8',
).replace(/\r\n/g, '\n').split('\n').slice(40, 48).join('\n');

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(), bucket_id text, name text, created_at timestamptz DEFAULT now());
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name, '/') $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, settings jsonb DEFAULT '[]');
CREATE TABLE public.company_members(user_id uuid, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, status text NOT NULL DEFAULT 'skickad', read boolean NOT NULL DEFAULT true, last_message_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id));
CREATE TABLE public.quotes(id uuid PRIMARY KEY, company_id uuid NOT NULL, thread_id uuid NOT NULL, nr text NOT NULL, version integer NOT NULL DEFAULT 1);
CREATE TABLE public.drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid UNIQUE, channel text, text text, attachments jsonb NOT NULL DEFAULT '[]', needs_review boolean NOT NULL DEFAULT false, edited boolean NOT NULL DEFAULT false, warnings jsonb NOT NULL DEFAULT '[]', updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE);
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, "from" text, channel text, text text, attachments jsonb DEFAULT '[]', approved_by uuid, delivery_status text NOT NULL DEFAULT 'sent', created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.audit_log(id uuid DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text, "after" jsonb);
GRANT USAGE ON SCHEMA public, storage, auth TO authenticated;
GRANT SELECT ON storage.objects TO authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT INSERT ON public.messages, public.audit_log TO authenticated;
`;

const C = '11111111-1111-4111-8111-111111111111';
const OC = '99999999-9999-4999-8999-999999999999';
const OWNER = '22222222-2222-4222-8222-222222222222';
const STAFF = '22222222-2222-4222-8222-222222222223';
const T1 = '33333333-3333-4333-8333-333333333331';
const T2 = '33333333-3333-4333-8333-333333333332';
const T3 = '33333333-3333-4333-8333-333333333333';
const OT = '88888888-8888-4888-8888-888888888888';
const Q1 = '44444444-4444-4444-8444-444444444441';
const Q2 = '44444444-4444-4444-8444-444444444442';
const SHA = 'a'.repeat(64);
const TOK1 = '1'.repeat(64);
const TOK2 = '2'.repeat(64);
const TOK3 = '3'.repeat(64);
const TOK4 = '4'.repeat(64);
const IP = 'f'.repeat(64);

let db: PGlite;
const err = async (query: string, params: unknown[] = []) => {
  try { await db.query(query, params); return 'ok'; } catch (e) { return (e as Error).message; }
};
const putPdf = (name: string, age = '0 seconds') =>
  db.exec(`INSERT INTO storage.objects(bucket_id,name,created_at) VALUES ('quote-pdfs','${name}', now() - interval '${age}')`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(prepareSend);
  await db.exec(sql);
  await db.exec(sql);
  await db.exec(`
    INSERT INTO companies VALUES ('${C}', true), ('${OC}', true);
    INSERT INTO company_members VALUES ('${OWNER}','${C}','ägare'), ('${STAFF}','${C}','användare');
    INSERT INTO threads(id,company_id,status,read) VALUES
      ('${T1}','${C}','skickad',true), ('${T2}','${C}','skickad',true), ('${T3}','${C}','skickad',true), ('${OT}','${OC}','skickad',true);
    INSERT INTO quotes VALUES ('${Q1}','${C}','${T1}','1004',1), ('${Q2}','${C}','${T1}','1004',2);
    INSERT INTO drafts(company_id,thread_id,channel,text,attachments) VALUES
      ('${C}','${T1}','email','Hej, här kommer offerten','["Offert #1004"]'::jsonb);
  `);
}, 60_000);

describe('quote delivery SQL', () => {
  it('enforces RLS on company_quote_settings, sent_quotes and quote-pdfs', async () => {
    await db.exec(`SET t.uid='${OWNER}'; SET ROLE authenticated;`);
    expect(await err(`INSERT INTO company_quote_settings(company_id,org_nr,validity_days) VALUES ('${C}','556123-4567',30)`)).toBe('ok');
    expect(await err(`INSERT INTO company_quote_settings(company_id,org_nr) VALUES ('${OC}','556999-0000')`)).toContain('row-level security');
    expect(await err(`INSERT INTO sent_quotes(company_id,thread_id,message_id,quote_nr,quote_version,prisform,snapshot,pdf_path,pdf_sha256,token_hash,expires_at) VALUES ('${C}','${T1}','${Q1}','1004',1,'fast','{}','${C}/a.pdf','${SHA}','${TOK1}',now()+interval '30 days')`)).toContain('permission denied');
    expect(await err(`SELECT estim_quote_portal_lookup('${TOK1}')`)).toContain('permission denied');

    await db.exec(`SET t.uid='${STAFF}';`);
    expect((await db.query<{ org_nr: string }>('SELECT org_nr FROM company_quote_settings')).rows).toEqual([{ org_nr: '556123-4567' }]);
    expect(await err(`UPDATE company_quote_settings SET validity_days=14 WHERE company_id='${C}'`)).toBe('ok');
    expect((await db.query<{ validity_days: number }>('SELECT validity_days FROM company_quote_settings')).rows).toEqual([{ validity_days: 30 }]);

    await db.exec('RESET ROLE; RESET t.uid;');
    await putPdf(`${C}/${T1}/own.pdf`);
    await putPdf(`${OC}/${OT}/other.pdf`);
    await db.exec(`SET t.uid='${STAFF}'; SET ROLE authenticated;`);
    expect((await db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id='quote-pdfs'`)).rows)
      .toEqual([{ name: `${C}/${T1}/own.pdf` }]);
    await db.exec('RESET ROLE; RESET t.uid;');
  });

  it('keeps estim_prepare_send working, refuses AI auto-replies, and supersedes earlier pending versions', async () => {
    await db.exec(`SET t.uid='${OWNER}';`);
    const mid1 = (await db.query<{ mid: string }>(`SELECT public.estim_prepare_send('${T1}') mid`)).rows[0]!.mid;
    await db.exec('RESET t.uid;');

    // Automatic AI message must be refused by estim_record_sent_quote.
    const aiMsg = (await db.query<{ id: string }>(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status) VALUES ('${C}','${T1}','ai','email','Auto','sending') RETURNING id`,
    )).rows[0]!.id;
    const p1 = `${C}/${T1}/v1.pdf`;
    await putPdf(p1);
    expect(await err(
      `SELECT * FROM estim_record_sent_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+interval '30 days')`,
      [C, T1, aiMsg, Q1, '1004', 1, 'ungefar', { total: 3564 }, p1, SHA, TOK1],
    )).toContain('manual_approval_required');

    // Human-approved v1 (Prisuppskattning) succeeds.
    const sq1 = (await db.query<{ id: string; prisform: string }>(
      `SELECT id, prisform FROM estim_record_sent_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+interval '30 days')`,
      [C, T1, mid1, Q1, '1004', 1, 'ungefar', { total: 3564 }, p1, SHA, TOK1],
    )).rows[0]!;
    expect(sq1.prisform).toBe('ungefar');

    // Opening v1 moves thread from skickad -> oppnad once.
    expect((await db.query<{ ok: boolean }>('SELECT estim_quote_portal_mark_opened($1) ok', [TOK1])).rows[0]!.ok).toBe(true);
    expect((await db.query<{ status: string }>('SELECT status FROM threads WHERE id=$1', [T1])).rows[0]!.status).toBe('oppnad');

    // Sending v2 (Slutgiltig offert) supersedes v1 and includes v1 in v2's history.
    const mid2 = (await db.query<{ id: string }>(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,approved_by,delivery_status) VALUES ('${C}','${T1}','vv','email','Slutgiltig','${OWNER}','sent') RETURNING id`,
    )).rows[0]!.id;
    const p2 = `${C}/${T1}/v2.pdf`;
    await putPdf(p2);
    await db.query(
      `SELECT * FROM estim_record_sent_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+interval '30 days')`,
      [C, T1, mid2, Q2, '1004', 2, 'fast', { total: 3564 }, p2, SHA, TOK2],
    );

    const oldLookup = (await db.query<{ res: Record<string, unknown> }>('SELECT estim_quote_portal_lookup($1) res', [TOK1])).rows[0]!.res;
    expect(oldLookup['status']).toBe('superseded');
    const oldDecide = (await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'proceeded','Kund',NULL,NULL,$2) res`, [TOK1, IP],
    )).rows[0]!.res;
    expect(oldDecide).toMatchObject({ ok: false, reason: 'superseded' });

    const newLookup = (await db.query<{ res: { status: string; history: { quote_version: number }[] } }>(
      'SELECT estim_quote_portal_lookup($1) res', [TOK2],
    )).rows[0]!.res;
    expect(newLookup.status).toBe('open');
    expect(newLookup.history.map((h) => h.quote_version)).toEqual([1]);

    // Accepting v2 marks thread vunnen, writes sys message & audit event matching quotes-overview.
    const badChoice = (await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'accepted','Anna', '{"owners":1.5}'::jsonb, NULL, $2) res`, [TOK2, IP],
    )).rows[0]!.res;
    expect(badChoice).toMatchObject({ ok: false, reason: 'invalid_choice' });

    const accepted = (await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'accepted','Anna Lind', '{"addOn":true,"owners":2}'::jsonb, NULL, $2) res`, [TOK2, IP],
    )).rows[0]!.res;
    expect(accepted).toMatchObject({ ok: true, decision: 'accepted' });
    expect((await db.query<{ status: string; read: boolean }>('SELECT status, read FROM threads WHERE id=$1', [T1])).rows[0])
      .toEqual({ status: 'vunnen', read: false });
    expect((await db.query<{ event: string }>(`SELECT event FROM audit_log WHERE event='Jobb markerat som vunnet'`)).rows).toHaveLength(1);
    // Double decision is refused.
    expect((await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'declined',NULL,NULL,'sent',$2) res`, [TOK2, IP],
    )).rows[0]!.res).toMatchObject({ ok: false, reason: 'already_decided' });
  });

  it('handles Prisuppskattning proceed (never vunnen), decline with reason, expiry, message move, and orphan cleanup', async () => {
    const mEst = (await db.query<{ id: string }>(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,approved_by,delivery_status) VALUES ('${C}','${T2}','vv','wa','Uppskattning','${OWNER}','sent') RETURNING id`,
    )).rows[0]!.id;
    const pEst = `${C}/${T2}/est.pdf`;
    await putPdf(pEst);
    await db.query(
      `SELECT * FROM estim_record_sent_quote($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,now()+interval '30 days')`,
      [C, T2, mEst, '1005', 1, 'ungefar', { total: 4200 }, pEst, SHA, TOK3],
    );
    // Cannot bind an estimate as 'accepted'.
    expect((await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'accepted','Erik',NULL,NULL,$2) res`, [TOK3, IP],
    )).rows[0]!.res).toMatchObject({ ok: false, reason: 'estimate_not_bindable' });

    // Proceeding marks thread unread + sys message, NOT vunnen.
    expect((await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'proceeded','Erik',NULL,'Boka gärna platsbesök',$2) res`, [TOK3, IP],
    )).rows[0]!.res).toMatchObject({ ok: true, decision: 'proceeded' });
    expect((await db.query<{ status: string; read: boolean }>('SELECT status, read FROM threads WHERE id=$1', [T2])).rows[0])
      .toEqual({ status: 'skickad', read: false });

    // Moving a message moves its sent_quotes row without breaking constraints.
    await db.exec(`UPDATE messages SET thread_id='${T3}' WHERE id='${mEst}'`);
    expect((await db.query<{ thread_id: string }>('SELECT thread_id FROM sent_quotes WHERE message_id=$1', [mEst])).rows[0]!.thread_id).toBe(T3);

    // Expired quote cannot be decided, and declined quote logs reason.
    const mDec = (await db.query<{ id: string }>(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,approved_by,delivery_status) VALUES ('${C}','${T3}','vv','email','Offert','${OWNER}','sent') RETURNING id`,
    )).rows[0]!.id;
    const pDec = `${C}/${T3}/dec.pdf`;
    await putPdf(pDec);
    await db.query(
      `SELECT * FROM estim_record_sent_quote($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,now()+interval '30 days')`,
      [C, T3, mDec, '1006', 1, 'fast', { total: 9000 }, pDec, SHA, TOK4],
    );
    await db.exec(`UPDATE sent_quotes SET expires_at = now() - interval '1 minute' WHERE token_hash='${TOK4}'`);
    expect((await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'declined',NULL,NULL,'För dyrt',$2) res`, [TOK4, IP],
    )).rows[0]!.res).toMatchObject({ ok: false, reason: 'expired' });
    await db.exec(`UPDATE sent_quotes SET expires_at = now() + interval '5 days' WHERE token_hash='${TOK4}'`);
    expect((await db.query<{ res: Record<string, unknown> }>(
      `SELECT estim_quote_portal_decide($1,'declined',NULL,NULL,'För dyrt',$2) res`, [TOK4, IP],
    )).rows[0]!.res).toMatchObject({ ok: true, decision: 'declined' });

    // Orphan cleanup finds old unreferenced PDFs and ignores referenced ones.
    const orphan = `${C}/${T3}/orphan.pdf`;
    await putPdf(orphan, '2 days');
    const orphans = (await db.query<{ path: string }>('SELECT path FROM estim_quote_pdf_cleanup(24, 100)')).rows.map((r) => r.path);
    expect(orphans).toContain(orphan);
    expect(orphans).not.toContain(pDec);
  });
});
