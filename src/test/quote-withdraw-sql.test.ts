// Real PostgreSQL (PGlite) checks of docs/quotes/quote-withdraw.sql on a minimal copy of the affected schema, on top
// of docs/quotes/quote-delivery.sql as it is applied. The file runs twice to prove it is idempotent, and the rollback
// file restores the constraint and the two portal functions exactly.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/\r\n/g, '\n');
const delivery = file('docs/quotes/quote-delivery.sql');
const sql = file('docs/quotes/quote-withdraw.sql');
const undo = file('docs/quotes/quote-withdraw-rollback.sql');
/** Checksums of the applied bodies, as the file asks the person who applies it to compare. */
const checksums = (text: string) =>
  Object.fromEntries([...text.matchAll(/^-- {3}(\S+)\s+([0-9a-f]{32})$/gm)].map((m) => [m[1]!, m[2]!]));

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
CREATE TABLE public.profiles(id uuid PRIMARY KEY, company_id uuid, display_name text NOT NULL DEFAULT '');
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, status text NOT NULL DEFAULT 'skickad', read boolean NOT NULL DEFAULT true, last_message_at timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00Z', updated_at timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00Z', UNIQUE(company_id,id));
CREATE TABLE public.quotes(id uuid PRIMARY KEY, company_id uuid NOT NULL, thread_id uuid NOT NULL, nr text NOT NULL, version integer NOT NULL DEFAULT 1);
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, "from" text, channel text, text text, attachments jsonb DEFAULT '[]', approved_by uuid, delivery_status text NOT NULL DEFAULT 'sent', created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.audit_log(id uuid DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text, "after" jsonb);
GRANT USAGE ON SCHEMA public, storage, auth TO anon, authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
`;

const C = '11111111-1111-4111-8111-111111111111';
const OC = '99999999-9999-4999-8999-999999999999';
const OWNER = '22222222-2222-4222-8222-222222222222';
const STAFF = '22222222-2222-4222-8222-222222222223';
const NAMELESS = '22222222-2222-4222-8222-222222222224';
const OUTSIDER = '77777777-7777-4777-8777-777777777777';
const STRANGER = '66666666-6666-4666-8666-666666666666';
const T_MAIN = '33333333-3333-4333-8333-333333333331';
const T_STATES = '33333333-3333-4333-8333-333333333332';
const T_DECLINE = '33333333-3333-4333-8333-333333333333';
const T_UNDO = '33333333-3333-4333-8333-333333333334';
const OT = '88888888-8888-4888-8888-888888888888';
const SHA = 'a'.repeat(64);
const IP = 'f'.repeat(64);
const tok = (n: number) => n.toString(16).padStart(2, '0').repeat(32);

type Json = Record<string, unknown>;
let db: PGlite;
let tokens = 0;
let appliedBefore: Record<string, string>;

const one = async <T,>(query: string, params: unknown[] = []) => (await db.query<T>(query, params)).rows[0]!;
const err = async (query: string, params: unknown[] = []) => {
  try { await db.query(query, params); return 'ok'; } catch (e) { return (e as Error).message; }
};
const bodies = async () =>
  Object.fromEntries((await db.query<{ proname: string; md5: string }>(
    `SELECT p.proname, md5(p.prosrc) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('estim_quote_portal_lookup','estim_quote_portal_decide')`,
  )).rows.map((r) => [r.proname, r.md5]));
const constraint = async () => (await one<{ def: string }>(
  `SELECT pg_get_constraintdef(oid) def FROM pg_constraint WHERE conrelid='public.sent_quotes'::regclass AND conname='sent_quotes_decision_check'`,
)).def;

/** A human-approved sent quote, recorded through the real estim_record_sent_quote. */
async function send(company: string, thread: string, nr: string, version: number, prisform: 'fast' | 'ungefar' = 'fast') {
  const token = tok(++tokens);
  const mid = (await one<{ id: string }>(
    `INSERT INTO messages(company_id,thread_id,"from",channel,text,approved_by,delivery_status) VALUES ($1,$2,'vv','email','Offert',$3,'sent') RETURNING id`,
    [company, thread, OWNER],
  )).id;
  const path = `${company}/${thread}/${token.slice(0, 8)}.pdf`;
  await db.query(`INSERT INTO storage.objects(bucket_id,name) VALUES ('quote-pdfs',$1)`, [path]);
  const id = (await one<{ id: string }>(
    `SELECT id FROM estim_record_sent_quote($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,now()+interval '30 days')`,
    [company, thread, mid, nr, version, prisform, { total: 1000 }, path, SHA, token],
  )).id;
  return { id, token };
}
/** Calls the RPC the way a signed-in member does: as role authenticated with their user id. */
async function withdrawAs(user: string, id: string) {
  await db.exec(`SET t.uid='${user}'; SET ROLE authenticated;`);
  try {
    return (await one<{ res: Json }>('SELECT public.estim_withdraw_sent_quote($1) res', [id])).res;
  } finally {
    await db.exec('RESET ROLE; RESET t.uid;');
  }
}
const lookup = async (token: string) =>
  (await one<{ res: { status: string; history: { quote_version: number; decision: string }[] } }>(
    'SELECT estim_quote_portal_lookup($1) res', [token],
  )).res;
const decide = async (token: string, decision: string, name: string | null = 'Kund') =>
  (await one<{ res: Json }>('SELECT estim_quote_portal_decide($1,$2,$3,NULL,NULL,$4) res', [token, decision, name, IP])).res;
const row = (id: string) =>
  one<{ decision: string; decided_at: string | null; decided_name: string | null; superseded_at: string | null }>(
    'SELECT decision, decided_at, decided_name, superseded_at FROM sent_quotes WHERE id=$1', [id],
  );
const thread = (id: string) =>
  one<{ status: string; read: boolean; last_message_at: string; updated_at: string }>(
    'SELECT status, read, last_message_at::text, updated_at::text FROM threads WHERE id=$1', [id],
  );
const sysTexts = async (id: string) =>
  (await db.query<{ text: string }>(`SELECT text FROM messages WHERE thread_id=$1 AND "from"='sys' ORDER BY created_at`, [id]))
    .rows.map((r) => r.text);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(delivery);
  appliedBefore = await bodies();
  await db.exec(sql);
  await db.exec(sql);
  await db.exec(`
    INSERT INTO companies VALUES ('${C}', true), ('${OC}', true);
    INSERT INTO company_members VALUES ('${OWNER}','${C}','ägare'), ('${STAFF}','${C}','användare'),
      ('${NAMELESS}','${C}','användare'), ('${OUTSIDER}','${OC}','ägare');
    INSERT INTO profiles VALUES ('${OWNER}','${C}','Anna Ägare'), ('${STAFF}','${C}','  Sam Snickare '),
      ('${NAMELESS}','${C}',''), ('${OUTSIDER}','${OC}','Olle Annan'), ('${STRANGER}',NULL,'Ingen Firma');
    INSERT INTO threads(id,company_id,status) VALUES
      ('${T_MAIN}','${C}','oppnad'), ('${T_STATES}','${C}','skickad'), ('${T_DECLINE}','${C}','skickad'),
      ('${T_UNDO}','${C}','skickad'), ('${OT}','${OC}','skickad');
  `);
}, 60_000);

describe('quote withdraw SQL', () => {
  it('replaces the two applied portal functions named in the file and accepts the new decision', async () => {
    expect(checksums(sql)).toEqual(appliedBefore);
    expect(checksums(undo)).toEqual(appliedBefore);
    expect(await bodies()).not.toEqual(appliedBefore);
    expect(await constraint()).toContain(`'withdrawn'`);
  });

  it('keeps companies apart and refuses callers who are not signed-in members', async () => {
    const own = await send(C, T_MAIN, '12', 1);
    const other = await send(OC, OT, '12', 1);

    // Another company's quote answers exactly like an id that does not exist, and stays untouched.
    const unknown = await withdrawAs(OWNER, '00000000-0000-4000-8000-000000000000');
    expect(unknown).toEqual({ ok: false, reason: 'not_found' });
    expect(await withdrawAs(OWNER, other.id)).toEqual(unknown);
    expect(await withdrawAs(OUTSIDER, own.id)).toEqual(unknown);
    expect((await row(own.id)).decision).toBe('pending');
    expect((await row(other.id)).decision).toBe('pending');
    expect(await sysTexts(T_MAIN)).toEqual([]);
    expect(await sysTexts(OT)).toEqual([]);

    // No session, an account without a company, a deactivated company, and the public role.
    expect(await err('SELECT public.estim_withdraw_sent_quote($1)', [own.id])).toContain('not_allowed');
    await db.exec(`SET t.uid='${STRANGER}'; SET ROLE authenticated;`);
    expect(await err('SELECT public.estim_withdraw_sent_quote($1)', [own.id])).toContain('not_allowed');
    await db.exec('RESET ROLE; RESET t.uid;');
    await db.exec(`UPDATE companies SET active=false WHERE id='${C}'`);
    await db.exec(`SET t.uid='${OWNER}'; SET ROLE authenticated;`);
    expect(await err('SELECT public.estim_withdraw_sent_quote($1)', [own.id])).toContain('not_allowed');
    await db.exec('RESET ROLE; RESET t.uid;');
    await db.exec(`UPDATE companies SET active=true WHERE id='${C}'`);
    await db.exec('SET ROLE anon;');
    expect(await err('SELECT public.estim_withdraw_sent_quote($1)', [own.id])).toContain('permission denied');
    await db.exec('RESET ROLE;');

    // A member still cannot change the row directly; the RPC is the only way.
    await db.exec(`SET t.uid='${OWNER}'; SET ROLE authenticated;`);
    expect(await err(`UPDATE sent_quotes SET decision='withdrawn', decided_at=now() WHERE id=$1`, [own.id])).toContain('permission denied');
    await db.exec('RESET ROLE; RESET t.uid;');
    expect((await row(own.id)).decision).toBe('pending');

    // The other company can withdraw its own quote.
    expect(await withdrawAs(OUTSIDER, other.id)).toMatchObject({ ok: true, decision: 'withdrawn' });
    expect(await sysTexts(OT)).toEqual(['Olle Annan drog in Offert #12']);
    expect((await row(own.id)).decision).toBe('pending');
  });

  it('withdraws a pending quote: decision, system message and audit, conversation otherwise untouched', async () => {
    const own = (await one<{ id: string; token_hash: string }>(
      `SELECT id, token_hash FROM sent_quotes WHERE thread_id='${T_MAIN}'`,
    ));
    const before = await thread(T_MAIN);
    const messagesBefore = (await one<{ n: number }>(`SELECT count(*)::int n FROM messages WHERE thread_id='${T_MAIN}'`)).n;

    const res = await withdrawAs(STAFF, own.id);
    expect(res).toMatchObject({ ok: true, id: own.id, thread_id: T_MAIN, decision: 'withdrawn', quote_nr: '12', quote_version: 1 });

    const after = await row(own.id);
    expect(after.decision).toBe('withdrawn');
    expect(after.decided_at).not.toBeNull();
    expect(after.decided_name).toBeNull();
    expect(after.superseded_at).toBeNull();

    // One new message, a system note: no channel, so nothing is delivered to the customer.
    const added = (await db.query<{ id: string; from: string; channel: string | null; text: string; approved_by: string | null }>(
      `SELECT id, "from", channel, text, approved_by FROM messages WHERE thread_id='${T_MAIN}' ORDER BY created_at OFFSET ${messagesBefore}`,
    )).rows;
    expect(added).toEqual([{ id: res['message_id'], from: 'sys', channel: null, text: 'Sam Snickare drog in Offert #12', approved_by: null }]);
    // The conversation stays as it was: status, read flag and order.
    expect(await thread(T_MAIN)).toEqual(before);

    const audit = (await db.query<{ user_id: string; after: Json }>(`SELECT user_id, "after" FROM audit_log WHERE event='Offert indragen' AND "after"->>'sent_quote_id'=$1`, [own.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.user_id).toBe(STAFF);
    expect(audit[0]!.after).toMatchObject({ thread_id: T_MAIN, decision: 'withdrawn', by: 'member', message_id: res['message_id'] });

    // A second attempt changes nothing and adds no message.
    expect(await withdrawAs(OWNER, own.id)).toEqual({ ok: false, reason: 'already_decided', decision: 'withdrawn' });
    expect(await sysTexts(T_MAIN)).toEqual(['Sam Snickare drog in Offert #12']);
  });

  it('refuses every quote that is not pending, or is superseded or expired', async () => {
    // Superseded by a newer version.
    const v1 = await send(C, T_STATES, '20', 1);
    const v2 = await send(C, T_STATES, '20', 2);
    expect(await withdrawAs(OWNER, v1.id)).toEqual({ ok: false, reason: 'superseded' });

    // Expired.
    await db.exec(`UPDATE sent_quotes SET expires_at = now() - interval '1 minute' WHERE id='${v2.id}'`);
    expect(await withdrawAs(OWNER, v2.id)).toEqual({ ok: false, reason: 'expired' });
    await db.exec(`UPDATE sent_quotes SET expires_at = now() + interval '5 days' WHERE id='${v2.id}'`);

    // Accepted by the customer.
    expect(await decide(v2.token, 'accepted', 'Anna Lind')).toMatchObject({ ok: true });
    expect(await withdrawAs(OWNER, v2.id)).toEqual({ ok: false, reason: 'already_decided', decision: 'accepted' });

    // Declined, and an estimate the customer wants to go on with.
    const v3 = await send(C, T_STATES, '20', 3);
    expect(await decide(v3.token, 'declined', null)).toMatchObject({ ok: true });
    expect(await withdrawAs(OWNER, v3.id)).toEqual({ ok: false, reason: 'already_decided', decision: 'declined' });
    const est = await send(C, T_STATES, '21', 1, 'ungefar');
    expect(await decide(est.token, 'proceeded', 'Erik')).toMatchObject({ ok: true });
    expect(await withdrawAs(OWNER, est.id)).toEqual({ ok: false, reason: 'already_decided', decision: 'proceeded' });

    const state = await db.query<{ decision: string }>(`SELECT decision FROM sent_quotes WHERE thread_id='${T_STATES}' ORDER BY created_at`);
    expect(state.rows.map((r) => r.decision)).toEqual(['pending', 'accepted', 'declined', 'proceeded']);
    expect((await sysTexts(T_STATES)).filter((t) => t.includes('drog in'))).toEqual([]);

    // A pending estimate can be withdrawn, with its own wording; an account without a name still gets a subject.
    const est2 = await send(C, T_STATES, '21', 2, 'ungefar');
    expect(await withdrawAs(NAMELESS, est2.id)).toMatchObject({ ok: true, prisform: 'ungefar' });
    expect((await sysTexts(T_STATES)).at(-1)).toBe('En användare drog in prisuppskattning #21');
  });

  it('closes the portal for a withdrawn quote: no open status, every decision refused', async () => {
    const own = await one<{ id: string; token_hash: string }>(`SELECT id, token_hash FROM sent_quotes WHERE thread_id='${T_MAIN}'`);
    expect((await lookup(own.token_hash)).status).toBe('withdrawn');
    // Still 'withdrawn' when it has also expired.
    await db.exec(`UPDATE sent_quotes SET expires_at = now() - interval '1 minute' WHERE id='${own.id}'`);
    expect((await lookup(own.token_hash)).status).toBe('withdrawn');
    await db.exec(`UPDATE sent_quotes SET expires_at = now() + interval '5 days' WHERE id='${own.id}'`);

    for (const decision of ['accepted', 'declined', 'proceeded']) {
      expect(await decide(own.token_hash, decision, 'Anna Lind')).toEqual({ ok: false, reason: 'withdrawn' });
    }
    expect((await row(own.id)).decision).toBe('withdrawn');
    expect(await sysTexts(T_MAIN)).toEqual(['Sam Snickare drog in Offert #12']);

    // Opening the link afterwards does not move the conversation.
    const before = await thread(T_MAIN);
    await db.query('SELECT estim_quote_portal_mark_opened($1)', [own.token_hash]);
    expect(await thread(T_MAIN)).toEqual(before);
    expect((await db.query(`SELECT 1 FROM audit_log WHERE event='Offert öppnad' AND "after"->>'sent_quote_id'=$1`, [own.id])).rows).toHaveLength(0);
  });

  it('treats a new version after a withdrawal as after a decline', async () => {
    // Reference: decline v1, then send v2.
    const d1 = await send(C, T_DECLINE, '30', 1);
    expect(await decide(d1.token, 'declined', null)).toMatchObject({ ok: true });
    const d2 = await send(C, T_DECLINE, '30', 2);

    // Same with a withdrawal (v1 on the main conversation was withdrawn above).
    const w1 = await one<{ id: string; token_hash: string }>(`SELECT id, token_hash FROM sent_quotes WHERE thread_id='${T_MAIN}'`);
    const w2 = await send(C, T_MAIN, '12', 2);

    // The earlier version keeps its final decision and is not marked superseded, in both cases.
    expect(await row(d1.id)).toMatchObject({ decision: 'declined', superseded_at: null });
    expect(await row(w1.id)).toMatchObject({ decision: 'withdrawn', superseded_at: null });
    expect((await lookup(d1.token)).status).toBe('declined');
    expect((await lookup(w1.token_hash)).status).toBe('withdrawn');
    expect(await decide(w1.token_hash, 'accepted', 'Anna Lind')).toEqual({ ok: false, reason: 'withdrawn' });

    // The new version is open and lists the earlier one in its history.
    const afterDecline = await lookup(d2.token);
    const afterWithdraw = await lookup(w2.token);
    expect(afterDecline.status).toBe('open');
    expect(afterWithdraw.status).toBe('open');
    expect(afterDecline.history.map((h) => [h.quote_version, h.decision])).toEqual([[1, 'declined']]);
    expect(afterWithdraw.history.map((h) => [h.quote_version, h.decision])).toEqual([[1, 'withdrawn']]);

    // And it can be answered: accepting it wins the job, exactly as after a decline.
    expect(await decide(d2.token, 'accepted', 'Anna Lind')).toMatchObject({ ok: true, decision: 'accepted' });
    expect(await decide(w2.token, 'accepted', 'Anna Lind')).toMatchObject({ ok: true, decision: 'accepted' });
    expect((await thread(T_DECLINE)).status).toBe('vunnen');
    expect((await thread(T_MAIN)).status).toBe('vunnen');
    expect((await row(w1.id)).decision).toBe('withdrawn');
  });

  it('rollback restores the old constraint and functions exactly, drops the RPC and keeps withdrawn links closed', async () => {
    const pending = await send(C, T_UNDO, '40', 1);
    const withdrawn = await one<{ id: string; token_hash: string; decided_at: string }>(
      `SELECT id, token_hash, decided_at::text FROM sent_quotes WHERE thread_id='${T_MAIN}' AND decision='withdrawn'`,
    );

    await db.exec(undo);
    await db.exec(undo);

    expect(await bodies()).toEqual(appliedBefore);
    expect(await constraint()).toBe(`CHECK ((decision = ANY (ARRAY['pending'::text, 'accepted'::text, 'proceeded'::text, 'declined'::text])))`);
    expect((await one<{ gone: boolean }>(`SELECT to_regprocedure('public.estim_withdraw_sent_quote(uuid)') IS NULL gone`)).gone).toBe(true);
    expect(await err(`UPDATE sent_quotes SET decision='withdrawn', decided_at=now() WHERE id=$1`, [pending.id])).toContain('sent_quotes_decision_check');
    // The portal functions are still service-role only.
    const acl = (await db.query<{ fn: string; anon: boolean; auth: boolean; svc: boolean }>(
      `SELECT p.proname fn, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
              has_function_privilege('service_role', p.oid, 'EXECUTE') svc
       FROM pg_proc p WHERE p.proname IN ('estim_quote_portal_lookup','estim_quote_portal_decide') ORDER BY 1`,
    )).rows;
    expect(acl).toEqual([
      { fn: 'estim_quote_portal_decide', anon: false, auth: false, svc: true },
      { fn: 'estim_quote_portal_lookup', anon: false, auth: false, svc: true },
    ]);

    // No withdrawn rows remain; the one that was withdrawn stays closed, as a superseded link.
    expect((await db.query(`SELECT 1 FROM sent_quotes WHERE decision='withdrawn'`)).rows).toHaveLength(0);
    const kept = await one<{ decision: string; decided_at: string | null; superseded_at: string }>(
      'SELECT decision, decided_at, superseded_at::text FROM sent_quotes WHERE id=$1', [withdrawn.id],
    );
    expect(kept).toEqual({ decision: 'pending', decided_at: null, superseded_at: withdrawn.decided_at });
    expect((await lookup(withdrawn.token_hash)).status).toBe('superseded');
    expect(await decide(withdrawn.token_hash, 'accepted', 'Anna Lind')).toEqual({ ok: false, reason: 'superseded' });
    expect(await sysTexts(T_MAIN)).toContain('Sam Snickare drog in Offert #12');

    // An ordinary pending quote works as before the proposal.
    expect((await lookup(pending.token)).status).toBe('open');
    expect(await decide(pending.token, 'declined', null)).toMatchObject({ ok: true, decision: 'declined' });

    // And the proposal can be applied again afterwards.
    await db.exec(sql);
    expect(await constraint()).toContain(`'withdrawn'`);
  });
});
