// estim Samtal, opt-in proposal suite (bun run test:samtal-proposals): docs/samtal/samtal-tenant-binding.sql applied to a
// disposable local PostgreSQL only. Every call needs a verified source at the table itself; unknown, unverified,
// revoked, conflicting and cross-company sources fail closed; shared numbers are never a company's number.
// Synthetic data only. No network, no shared database.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { a10Database } from '../../../src/test/helpers/a10-local-db';
import { scalar, LOCAL_A as A, LOCAL_B as B, LOCAL_OWNER as owner, LOCAL_STAFF as staff, LOCAL_OTHER as other, type LocalSession } from '../../../src/test/helpers/samtal-postgres-local';

const NUMBER_A = '+46701111111', NUMBER_B = '+46702222222', SHARED = '+46709999999';
let pg: Awaited<ReturnType<typeof a10Database>>, service: LocalSession, ownerA: LocalSession;
const calls = (provider: string) => scalar<number>(pg.admin, 'SELECT count(*)::int AS v FROM samtal_calls WHERE provider=$1', [provider]);
const now = () => new Date().toISOString();
const payload = (provider: string, id: string, to = NUMBER_A) => ({ provider, provider_call_id: id, to_phone: to, from_phone: '+46701234567', started_at: now(), ended_at: now(), duration_seconds: 30 });
const recover = (p: Record<string, unknown>) => scalar<{ status: string; company_id?: string }>(service, "SELECT samtal_ingest_recover($1,$2,'mp3') AS v", [p, randomUUID()]);
// A direct database write as the database owner (triggers bind even a superuser; RLS and grants do not apply).
const insert = (o: { company: string; user: string | null; number: string | null; provider: string; kind?: string }) => pg.admin.query(
  `INSERT INTO samtal_calls(company_id,user_id,number_id,provider,provider_call_id,started_at,delete_after,safety_version,kind)
   VALUES($1,$2,$3,$4,$5,now(),now()+interval '30 days',2,$6)`, [o.company, o.user, o.number, o.provider, randomUUID(), o.kind ?? 'telefonsamtal']);
const numberOf = (company: string) => scalar<string>(pg.admin, 'SELECT id::text AS v FROM samtal_numbers WHERE company_id=$1', [company]);

describe('verified tenant binding for every call (samtal-tenant-binding.sql)', () => {
  beforeAll(async () => {
    pg = await a10Database();
    await pg.admin.exec(readFileSync(path.resolve(process.cwd(), 'docs/samtal/ring-estim-demo.sql'), 'utf8'));
    await pg.admin.exec(readFileSync(path.resolve(process.cwd(), 'docs/samtal/samtal-tenant-binding.sql'), 'utf8'));
    await pg.admin.exec("INSERT INTO samtal_webhook_providers(provider) VALUES('synthetic') ON CONFLICT DO NOTHING;");
    await pg.admin.query("INSERT INTO samtal_provider_accounts(company_id,user_id,provider,account_ref,number_id,verified_at) SELECT $1,$2,'synthetic','acct-a',id,now() FROM samtal_numbers WHERE company_id=$1", [A, staff]);
    await pg.admin.query("INSERT INTO samtal_ring_identities(company_id,user_id,provider,account_ref,verified_at,verified_by,evidence_kind) VALUES($1,$2,'referens','acct-ring',now(),$3,'referens')", [A, staff, owner]);
    await pg.admin.query('INSERT INTO samtal_shared_numbers(phone_e164) VALUES($1)', [SHARED]);
    service = await pg.connect('service_role');
    ownerA = await pg.connect();
    await ownerA.exec(`SET ROLE authenticated;SET request.jwt.claim.sub='${owner}'`);
  }, 180000);
  afterAll(async () => { await pg?.close(); });

  it('a customer call from an unregistered provider is refused, even to a real number of the company', async () => {
    await expect(recover(payload('lynes', randomUUID()))).rejects.toThrow(/provider_call_unbound/);
    await expect(insert({ company: A, user: staff, number: await numberOf(A), provider: 'lynes' })).rejects.toThrow(/provider_call_unbound/);
    expect(await calls('lynes')).toBe(0);
  });

  it('a registered provider needs the binding from a verified account; with it the call lands in that company only', async () => {
    await expect(recover(payload('synthetic', randomUUID()))).rejects.toThrow(/provider_call_unbound/);
    const id = randomUUID();
    const bound = await scalar<{ ok?: boolean; company_id?: string }>(service, "SELECT samtal_bind_provider_call('synthetic',$1,'inbound','acct-a',$2) AS v", [id, NUMBER_A]);
    expect(bound).toMatchObject({ ok: true, company_id: A });
    expect(await recover(payload('synthetic', id))).toMatchObject({ status: 'upload', company_id: A });
    // The same bound call cannot be written into another company, not even directly.
    await expect(pg.admin.query(`INSERT INTO samtal_calls(company_id,user_id,number_id,provider,provider_call_id,started_at,delete_after,safety_version)
      VALUES($1,$2,$3,'synthetic',$4,now(),now()+interval '30 days',2)`, [B, other, await numberOf(B), id])).rejects.toThrow();
    const unbound = randomUUID();
    await scalar(service, "SELECT samtal_bind_provider_call('synthetic',$1,'inbound','acct-a',$2) AS v", [unbound, NUMBER_A]);
    await expect(pg.admin.query(`INSERT INTO samtal_calls(company_id,user_id,number_id,provider,provider_call_id,started_at,delete_after,safety_version)
      VALUES($1,$2,$3,'synthetic',$4,now(),now()+interval '30 days',2)`, [B, other, await numberOf(B), unbound])).rejects.toThrow(/provider_call_tenant_mismatch/);
  });

  it('unknown, unverified and revoked provider accounts bind nothing', async () => {
    expect(await scalar(service, "SELECT samtal_bind_provider_call('synthetic',$1,'inbound','acct-unknown',$2) AS v", [randomUUID(), NUMBER_A])).toMatchObject({ code: 'identity_unknown' });
    await pg.admin.query("INSERT INTO samtal_provider_accounts(company_id,user_id,provider,account_ref,number_id) SELECT $1,$2,'synthetic','acct-b',id FROM samtal_numbers WHERE company_id=$1", [B, other]);
    expect(await scalar(service, "SELECT samtal_bind_provider_call('synthetic',$1,'inbound','acct-b',$2) AS v", [randomUUID(), NUMBER_B])).toMatchObject({ code: 'identity_unverified' });
    expect(await scalar(service, "SELECT samtal_bind_provider_call('synthetic',$1,'outbound',NULL,$2) AS v", [randomUUID(), SHARED])).toMatchObject({ code: 'shared_number_unresolvable' });
  });

  it('Testsamtal is accepted only on an active number of the same company and employee', async () => {
    expect(await recover(payload('manuell_test', randomUUID()))).toMatchObject({ status: 'upload', company_id: A });
    await expect(insert({ company: A, user: staff, number: await numberOf(B), provider: 'manuell_test' })).rejects.toThrow();
    await expect(insert({ company: A, user: owner, number: await numberOf(A), provider: 'manuell_test' })).rejects.toThrow(/provider_call_unbound/);
    await expect(insert({ company: A, user: staff, number: await numberOf(A), provider: 'manuell_test', kind: 'rostanteckning' })).rejects.toThrow(/provider_call_unbound/);
  });

  it('Ring estim in the app: a voice note by a member of the company only', async () => {
    const ok = await scalar<{ status: string; company_id?: string }>(service, "SELECT samtal_ring_ingest_app($1,$2,$3,NULL,$4,'mp3') AS v",
      [A, staff, { provider: 'estim_app', provider_call_id: `app-${randomUUID()}`, account_ref: null, started_at: now(), ended_at: now(), duration_seconds: 30 }, randomUUID()]);
    expect(ok).toMatchObject({ status: 'upload', company_id: A });
    await expect(insert({ company: A, user: other, number: null, provider: 'estim_app', kind: 'rostanteckning' })).rejects.toThrow(/provider_call_unbound/);
    await expect(insert({ company: A, user: staff, number: null, provider: 'estim_app' })).rejects.toThrow(/provider_call_unbound/);
  });

  it('a provider voice note needs a live Ring identity of that provider, company and employee; revocation stops it', async () => {
    const note = () => scalar<{ status: string; company_id?: string; reason?: string }>(service, "SELECT samtal_ring_ingest($1,true,NULL,$2,'mp3') AS v",
      [{ provider: 'referens', provider_call_id: randomUUID(), account_ref: 'acct-ring', started_at: now(), ended_at: now(), duration_seconds: 30 }, randomUUID()]);
    expect(await note()).toMatchObject({ status: 'upload', company_id: A });
    await expect(insert({ company: B, user: other, number: null, provider: 'referens', kind: 'rostanteckning' })).rejects.toThrow(/provider_call_unbound/);
    await expect(insert({ company: A, user: staff, number: null, provider: 'lynes', kind: 'rostanteckning' })).rejects.toThrow(/provider_call_unbound/);
    await pg.admin.query("UPDATE samtal_ring_identities SET revoked_at=now() WHERE account_ref='acct-ring'");
    expect(await note()).toMatchObject({ status: 'rejected' });
    await expect(insert({ company: A, user: staff, number: null, provider: 'referens', kind: 'rostanteckning' })).rejects.toThrow(/provider_call_unbound/);
    await pg.admin.query("UPDATE samtal_ring_identities SET revoked_at=NULL WHERE account_ref='acct-ring'");
  });

  it('a deactivated company receives nothing, whatever the source', async () => {
    await pg.admin.query('UPDATE companies SET active=false WHERE id=$1', [B]);
    try {
      await expect(insert({ company: B, user: other, number: await numberOf(B), provider: 'manuell_test' })).rejects.toThrow(/provider_call_unbound/);
      await expect(insert({ company: B, user: other, number: null, provider: 'estim_app', kind: 'rostanteckning' })).rejects.toThrow(/provider_call_unbound/);
    } finally { await pg.admin.query('UPDATE companies SET active=true WHERE id=$1', [B]); }
  });

  it('a stored call never moves to another company, provider, call id, kind or employee; only detaching is allowed', async () => {
    const call = await scalar<string>(pg.admin, "SELECT id::text AS v FROM samtal_calls WHERE company_id=$1 AND provider='manuell_test' LIMIT 1", [A]);
    const changes: [string, unknown[]][] = [['company_id=$2', [B]], ["provider='lynes'", []], ["provider_call_id='moved'", []], ["kind='rostanteckning'", []], ['user_id=$2', [owner]]];
    for (const [set, values] of changes)
      await expect(pg.admin.query(`UPDATE samtal_calls SET ${set} WHERE id=$1`, [call, ...values])).rejects.toThrow(/samtal_call_identity_immutable/);
    await pg.admin.query('UPDATE samtal_calls SET user_id=NULL, number_id=NULL WHERE id=$1', [call]);
    expect(await scalar<string | null>(pg.admin, 'SELECT user_id::text AS v FROM samtal_calls WHERE id=$1', [call])).toBeNull();
  });

  it('a shared estim number can never be a company number, by an owner or directly; a used number cannot become shared', async () => {
    await expect(ownerA.query('INSERT INTO samtal_numbers(company_id,user_id,phone_e164) VALUES($1,$2,$3)', [A, staff, SHARED])).rejects.toThrow(/shared_number_not_assignable/);
    await expect(pg.admin.query('INSERT INTO samtal_numbers(company_id,user_id,phone_e164) VALUES($1,$2,$3)', [A, staff, SHARED])).rejects.toThrow(/shared_number_not_assignable/);
    await expect(ownerA.query('UPDATE samtal_numbers SET phone_e164=$1 WHERE company_id=$2', [SHARED, A])).rejects.toThrow(/shared_number_not_assignable/);
    await expect(pg.admin.query('INSERT INTO samtal_shared_numbers(phone_e164) VALUES($1)', [NUMBER_B])).rejects.toThrow(/shared_number_not_assignable/);
    expect(await scalar<number>(pg.admin, 'SELECT count(*)::int AS v FROM samtal_numbers WHERE phone_e164=$1', [SHARED])).toBe(0);
  });
});
