// estim Samtal, Ring estim migration (docs/samtal/ring-estim-demo.sql, prepared, not applied): every replaced function
// is the current migration's text with only the intended lines changed, and the new app-session ingest repeats the
// provider ingest's checks. Reads files only.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8').replace(/\r\n/g, '\n');
const sql = read('docs/samtal/ring-estim-demo.sql');
const between = (text: string, start: string, end: string) => { const i = text.indexOf(start); if (i < 0) throw new Error(`missing ${start}`); return text.slice(i, text.indexOf(end, i) + end.length); };
// The text without the lines that contain any of the markers (the changed lines), for an exact comparison of the rest.
const without = (text: string, markers: string[]) => text.split('\n').filter(l => !markers.some(m => l.includes(m))).join('\n');
const removedOrAdded = (text: string, markers: string[]) => text.split('\n').filter(l => markers.some(m => l.includes(m)));

describe('Ring estim migration: replaced functions change only the intended lines', () => {
  it('samtal_a9_candidates: street part, tolerant names and addresses, newest first, the customer place', () => {
    const before = between(read('supabase/migrations/20261127104244_7e2ea72f-e8a0-4055-8953-b09f32bd6390.sql'), 'CREATE FUNCTION public.samtal_a9_candidates(', 'END $$;');
    const after = between(sql, 'CREATE OR REPLACE FUNCTION public.samtal_a9_candidates(', 'END $$;');
    const changedLines = ['FUNCTION public.samtal_a9_candidates(', 'DECLARE c samtal_calls;', '  (SELECT ', ' ), limited AS', ' -- The street part', ' st:=', '  -- Names:', '  -- Addresses:'];
    expect(without(after, changedLines)).toBe(without(before, changedLines));
    expect(removedOrAdded(before, changedLines)).toHaveLength(6);
    expect(after).toContain("st:=samtal_a9_text(split_part(coalesce(p_address,''),',',1));");
    expect(after).toContain("samtal_a9_text(name)=n OR samtal_a9_text(name) LIKE n||' %' OR n LIKE samtal_a9_text(name)||' %'");
    expect(after).toContain('ORDER BY x.created_at DESC,x.id LIMIT 21');
    expect(after).toContain('limited AS (SELECT id,company_id,name,phone,address,place FROM hit ORDER BY created_at DESC,id LIMIT 21)');
    // Every lookup branch stays scoped to the company.
    const branches = after.split('\n').filter(l => l.startsWith('  (SELECT '));
    expect(branches).toHaveLength(3);
    for (const b of branches) expect(b).toMatch(/WHERE (x\.)?company_id=p_company AND/);
  });
  it('samtal_a9_save: only the rule for a clearly new customer', () => {
    const before = read('supabase/migrations/20261127125705_51bfc5c2-150a-4c47-9795-ec8a7fd4b197.sql').trim();
    const after = between(sql, 'CREATE OR REPLACE FUNCTION public.samtal_a9_save(', 'END $function$;');
    const changedLines = [' -- A clearly new customer', ' -- could be the same customer', "IF customer IS NULL AND p_customer->>'state'='new'"];
    expect(without(after, changedLines)).toBe(without(before, changedLines));
    expect(before).toContain("cardinality(coalesce(m.customer_candidates,'{}'))=0");
    expect(after).toContain("jsonb_array_length(coalesce(p_customer->'alternatives','[]'::jsonb))=0 AND NOT m.customer_truncated THEN result_state:='new';");
  });
  it('samtal_a10_handoff: the complete message and the new customer place, nothing else', () => {
    const before = between(read('supabase/migrations/20261127131507_8bfcee45-71b0-4e34-ae89-379df7188938.sql'), 'CREATE OR REPLACE FUNCTION public.samtal_a10_handoff(', 'END $function$;');
    const after = between(sql, 'CREATE OR REPLACE FUNCTION public.samtal_a10_handoff(', 'END $function$;');
    const changedLines = ['    INSERT INTO customers(company_id,name,address', ' body:=coalesce(', ' -- The complete Inkorg message', ' -- existing quote engine reads all of it', ' -- Added to an existing assignment', ' IF NOT p_create THEN body:='];
    expect(without(after, changedLines)).toBe(without(before, changedLines));
    expect(after).toContain("INSERT INTO customers(company_id,name,address,place,phone) VALUES(p_company,n,a,nullif(left(trim(coalesce(p_identity->>'place','')),200),''),ph)");
    expect(after).toContain("IF NOT p_create THEN body:=left('Tillägg till pågående uppdrag: tidigare arbeten, antal och tider i tråden gäller om de inte ändras eller tas bort nedan.'||chr(10)||body,30000); END IF;");
    expect(after).toContain("body:=coalesce(nullif(left(c.extraction->>'handoff_text',30000),''),nullif(c.extraction#>>'{interpretation,fields,description,value}',''),nullif(c.extraction#>>'{voice_note,work,0}',''),p_title);");
  });
});

describe('Ring estim migration: the app-session ingest', () => {
  const app = between(sql, 'CREATE OR REPLACE FUNCTION public.samtal_ring_ingest_app(', 'END $$;');
  const provider = between(read('supabase/migrations/20261127103626_c2d26540-bf24-4723-9fbc-610e7859614e.sql'), 'CREATE FUNCTION public.samtal_ring_ingest(', 'END $$;');
  it('accepts only the app provider id, verifies membership and an active company in the database, and is server only', () => {
    expect(app).toContain("payload->>'provider' IS DISTINCT FROM 'estim_app'");
    expect(app).toContain('FROM company_members m JOIN companies x ON x.id = m.company_id AND x.active WHERE m.company_id = p_company AND m.user_id = p_user');
    expect(app).toContain("samtal_ring_reject(digest, 'not_member')");
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.samtal_ring_ingest_app(uuid, uuid, jsonb, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.samtal_ring_ingest_app(uuid, uuid, jsonb, jsonb, uuid, text) TO service_role;');
  });
  it('repeats the provider ingest\'s transcript, replay, backpressure, call creation and audio reservation steps', () => {
    for (const step of ["p_transcript#>>'{provenance,kind}' IS DISTINCT FROM 'provider'", 'samtal_replay_denials', 'l.tenant_pending', 'samtal_reserve_audio(c.id, c.company_id, p_request, p_extension)'])
      expect(provider.includes(step) && app.includes(step)).toBe(true);
    expect(app).toContain('c := samtal_ring_create_call(p_company, p_user, payload);');
    // The provider account path is not used for an app session.
    expect(app).not.toContain('samtal_ring_resolve');
  });
  it('task kinds and the booking state are added without dropping other constraints', () => {
    expect(sql).toContain("pg_get_constraintdef(oid) LIKE '%ring_tillbaka%'");
    expect(sql).toContain("CHECK (kind IN ('ring_tillbaka','platsbesok','arbetsstart','offert','uppgift','paminnelse'))");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS booking text CHECK (booking IN ('bokad','preliminar'))");
  });
});
