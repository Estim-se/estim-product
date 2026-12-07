// Real PostgreSQL (PGlite) checks of docs/inbox/lazy-inbox.sql (flag LAZY_INBOX). The parity test hydrates the same
// synthetic company twice, from the full read and from the three functions, and requires every value the lists, cards,
// Hem and Offerter derive to be identical.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { workspaceState } from '@/lib/real-store';
import { initial } from '@/lib/estim-store';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { realSentStatus } from '@/lib/real-presentation';
import { quoteMetaFromData } from '@/lib/quotes-overview';
import { slimAudit } from '@/lib/workspace-columns';
import type { WorkspaceData } from '@/lib/real.functions';

const sql = readFileSync(resolve(__dirname, '../../docs/inbox/lazy-inbox.sql'), 'utf8');

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, settings jsonb DEFAULT '[]', whatsapp_auto_reply boolean DEFAULT false);
CREATE TABLE public.company_members(user_id uuid, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.customers(id uuid PRIMARY KEY, company_id uuid, name text, phone text, email text, place text, address text);
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, customer_id uuid, channel text, status text DEFAULT 'svar', job text DEFAULT '', place text, why text DEFAULT '', asks jsonb DEFAULT '[]', facts jsonb DEFAULT '[]', read boolean DEFAULT false, autopilot boolean DEFAULT false, whatsapp_auto_override boolean, pending_sender jsonb, suggested_merge_thread_id uuid, last_message_at timestamptz DEFAULT now(), last_customer_wa_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.messages(id uuid PRIMARY KEY, company_id uuid NOT NULL, thread_id uuid NOT NULL, "from" text NOT NULL, channel text, text text NOT NULL DEFAULT '', attachments jsonb NOT NULL DEFAULT '[]', attachment_files jsonb NOT NULL DEFAULT '[]', document_ids jsonb NOT NULL DEFAULT '[]', approved_by uuid, delivery_status text NOT NULL DEFAULT 'sent', delivery_error text, provider_message_id text, rfc_message_id text, email_subject text, in_reply_to text, sent_at timestamptz NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.company_document_deliveries(id uuid PRIMARY KEY, company_id uuid, thread_id uuid, message_id uuid, name text, state text);
CREATE TABLE public.quotes(id uuid PRIMARY KEY, company_id uuid, thread_id uuid, nr text, version int, owners int DEFAULT 1, add_on boolean DEFAULT false, prisform text DEFAULT 'fast', lines jsonb DEFAULT '[]', status text DEFAULT 'utkast', created_at timestamptz NOT NULL, updated_at timestamptz DEFAULT now());
CREATE TABLE public.audit_log(id uuid PRIMARY KEY, company_id uuid, user_id uuid, event text, actor_name text DEFAULT '', approved_name text DEFAULT '', "before" jsonb, "after" jsonb, created_at timestamptz NOT NULL, updated_at timestamptz DEFAULT now());
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY; ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY; ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY; ALTER TABLE public.company_document_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY c ON public.messages FOR SELECT TO authenticated USING (company_id = public.my_company());
CREATE POLICY c ON public.quotes FOR SELECT TO authenticated USING (company_id = public.my_company());
CREATE POLICY c ON public.audit_log FOR SELECT TO authenticated USING (company_id = public.my_company());
CREATE POLICY c ON public.company_document_deliveries FOR SELECT TO authenticated USING (company_id = public.my_company());
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
`;

const C = '11111111-1111-4111-8111-111111111111', OC = '99999999-9999-4999-8999-999999999999';
const U = '22222222-2222-4222-8222-222222222222', OU = '88888888-8888-4888-8888-888888888888';
const uuid = (prefix: string, n: number) => `${prefix}${String(n).padStart(6, '0')}-0000-4000-8000-000000000000`;

// Deterministic pseudo-random data, so a failure always reproduces.
let seed = 7;
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;

let db: PGlite;
let full: WorkspaceData, lazy: WorkspaceData;
const THREADS = 14;

async function as<T>(uid: string, query: string): Promise<T[]> {
  await db.exec(`SET t.uid = '${uid}'; SET ROLE authenticated`);
  try { return (await db.query<T>(query)).rows; } finally { await db.exec('RESET ROLE') }
}
const iso = (rows: Record<string, unknown>[]) => rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(sql); await db.exec(sql);
  await db.exec(`INSERT INTO companies(id) VALUES ('${C}'),('${OC}'); INSERT INTO company_members VALUES ('${U}','${C}','owner'),('${OU}','${OC}','owner');`);
  const base = Date.parse('2026-11-01T08:00:00Z');
  let msgN = 0, qN = 0, aN = 0, dN = 0;
  for (let t = 0; t < THREADS; t++) {
    const tid = uuid('a1', t), cid = uuid('c1', t), ch = pick(['email', 'wa']);
    await db.exec(`INSERT INTO customers VALUES ('${cid}','${C}','Kund ${t}','070${t}','k${t}@x.se','Ort','Gata')`);
    await db.exec(`INSERT INTO threads(id,company_id,customer_id,channel,job) VALUES ('${tid}','${C}','${cid}','${ch}','Jobb ${t}')`);
    const count = t === 0 ? 0 : 1 + Math.floor(rand() * 12);
    let at = base + t * 86_400_000;
    for (let i = 0; i < count; i++) {
      at += pick([0, 60_000, 3_600_000]); // equal timestamps happen
      const from = pick(['kund', 'kund', 'vv', 'ai', 'sys']);
      const mch = rand() < 0.2 ? (ch === 'wa' ? 'email' : 'wa') : ch;
      const status = from === 'kund' || from === 'sys' ? 'sent' : pick(['sent', 'sent', 'not_sent', 'sending']);
      const att = from === 'vv' && rand() < 0.3 ? `["Offert #${100 + t}"]` : rand() < 0.1 ? '["bild.jpg"]' : '[]';
      const id = uuid('b1', msgN++);
      const ts = new Date(at).toISOString();
      await db.exec(`INSERT INTO messages(id,company_id,thread_id,"from",channel,text,attachments,delivery_status,delivery_error,provider_message_id,sent_at,created_at)
        VALUES ('${id}','${C}','${tid}','${from}','${mch}','Text ${t}.${i}','${att}','${status}',${status === 'not_sent' ? "'fel'" : 'NULL'},${rand() < 0.5 ? `'p${msgN}'` : 'NULL'},'${ts}','${ts}')`);
      if (status !== 'sent' && rand() < 0.3) await db.exec(`INSERT INTO company_document_deliveries VALUES ('${uuid('d1', dN++)}','${C}','${tid}','${id}','Intyg.pdf','sent')`);
    }
    for (let v = 1; v <= Math.floor(rand() * 4); v++)
      await db.exec(`INSERT INTO quotes(id,company_id,thread_id,nr,version,created_at) VALUES ('${uuid('e1', qN++)}','${C}','${tid}','${100 + t}',${v},'${new Date(base + v * 1000).toISOString()}')`);
    for (let e = 0; e < Math.floor(rand() * 5); e++)
      await db.exec(`INSERT INTO audit_log(id,company_id,event,"after",created_at) VALUES ('${uuid('f1', aN++)}','${C}','${pick(['Svar skickat', 'Jobb markerat som vunnet', 'Offert ändrad'])}','{"thread_id":"${tid}"}','${new Date(base + t * 1000 + e * 60_000).toISOString()}')`);
  }
  // Another company's rows must never appear.
  await db.exec(`INSERT INTO threads(id,company_id,channel) VALUES ('${uuid('a9', 1)}','${OC}','email');
    INSERT INTO messages(id,company_id,thread_id,"from",channel,text,sent_at,created_at) VALUES ('${uuid('b9', 1)}','${OC}','${uuid('a9', 1)}','kund','email','annan','2026-12-01','2026-12-01');
    INSERT INTO quotes(id,company_id,thread_id,nr,version,created_at) VALUES ('${uuid('e9', 1)}','${OC}','${uuid('a9', 1)}','1',1,'2026-12-01');
    INSERT INTO audit_log(id,company_id,event,"after",created_at) VALUES ('${uuid('f9', 1)}','${OC}','x','{"thread_id":"${uuid('a9', 1)}"}','2026-12-01');`);

  const q = (s: string) => db.query<Record<string, unknown>>(s).then(r => iso(r.rows));
  const threads = await q(`SELECT * FROM threads WHERE company_id='${C}' ORDER BY last_message_at DESC`);
  const customers = await q(`SELECT * FROM customers WHERE company_id='${C}'`);
  const documentDeliveries = await q(`SELECT id,name,message_id,thread_id FROM company_document_deliveries WHERE company_id='${C}' AND state='sent'`);
  const common = { platform: false, role: 'ägare', company: { id: C, settings: [], whatsapp_auto_reply: false }, profile: null, threads, customers, drafts: [], moments: [], channels: [], documentLibrary: [], documentDeliveries, whatsAppSendingConnected: false };
  full = { ...common,
    messages: await q(`SELECT * FROM messages WHERE company_id='${C}' ORDER BY sent_at, created_at, id`),
    quotes: await q(`SELECT * FROM quotes WHERE company_id='${C}' ORDER BY version DESC`),
    audit: slimAudit(iso(await as(U, `SELECT id, created_at, event, actor_name, approved_name, "after"->>'thread_id' AS thread_id FROM audit_log ORDER BY created_at DESC`)) as never),
  } as unknown as WorkspaceData;
  lazy = { ...common,
    messages: iso(await as(U, 'SELECT * FROM estim_workspace_messages()')),
    quotes: iso(await as(U, 'SELECT * FROM estim_workspace_quotes()')),
    audit: slimAudit(iso(await as(U, 'SELECT * FROM estim_workspace_audit()')) as never),
  } as unknown as WorkspaceData;
}, 60_000);

describe('lazy inbox SQL', () => {
  it('reads far fewer rows than the full read, and only the own company', () => {
    expect(lazy.messages.length).toBeLessThan(full.messages.length);
    expect(lazy.quotes.length).toBeLessThanOrEqual(THREADS);
    expect(lazy.messages.every(m => m.company_id === C)).toBe(true);
    expect(lazy.quotes.every(q => q.company_id === C)).toBe(true);
  });

  it('gives every list, card, Hem and Offerter value the full read gives', () => {
    const now = initial();
    const a = workspaceState(full, now), b = workspaceState(lazy, now);
    const metaA = quoteMetaFromData(full), metaB = quoteMetaFromData(lazy);
    expect(b.threads.map(t => t.id)).toEqual(a.threads.map(t => t.id));
    for (const [ta, tb] of a.threads.map((t, i) => [t, b.threads[i]!] as const)) {
      const view = (t: typeof ta) => ({
        last: t.msgs.at(-1)?.id ?? null,
        lastText: t.msgs.at(-1)?.text ?? null,
        lastCustomer: [...t.msgs].reverse().find(m => m.from === 'kund')?.id ?? null,
        lastWithText: [...t.msgs].reverse().find(m => m.text)?.id ?? null,
        deliveryError: t.deliveryError ?? null, waSent: t.waSent, emailSent: t.emailSent,
        chs: [...t.chs].sort(), aiMayDraft: canUseAiDraft(t.msgs), quoteSent: t.msgs.some(m => m.quote),
        sentStatus: realSentStatus(t), quote: t.q, latestEvent: t.events.at(-1)?.[2] ?? null,
      });
      expect({ id: tb.id, ...view(tb) }).toEqual({ id: ta.id, ...view(ta) });
      expect(metaB.get(ta.id) ?? null).toEqual(metaA.get(ta.id) ?? null);
    }
  });

  it('returns the latest quote version per conversation only', async () => {
    const versions = await as<{ thread_id: string; version: number }>(U, 'SELECT thread_id, version FROM estim_workspace_quotes()');
    const max = await db.query<{ thread_id: string; v: number }>(`SELECT thread_id, max(version) AS v FROM quotes WHERE company_id='${C}' GROUP BY thread_id`);
    expect(new Map(versions.map(v => [v.thread_id, v.version]))).toEqual(new Map(max.rows.map(r => [r.thread_id, r.v])));
  });

  it('shows another company nothing of ours', async () => {
    const theirs = await as<{ thread_id: string }>(OU, 'SELECT thread_id FROM estim_workspace_messages()');
    expect(theirs.map(r => r.thread_id)).toEqual([uuid('a9', 1)]);
    expect(await as(OU, 'SELECT * FROM estim_workspace_quotes()')).toHaveLength(1);
    expect(await as(OU, 'SELECT * FROM estim_workspace_audit()')).toHaveLength(1);
  });
});
