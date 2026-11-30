// estim Samtal matching migration (docs/samtal/samtal-matching.sql, prepared, not applied): each replaced function is
// the current migration's text with only the intended lines changed. Reads files only.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8').replace(/\r\n/g, '\n');
const sql = read('docs/samtal/samtal-matching.sql');
const current = read(`supabase/migrations/${readdirSync(resolve(root, 'supabase/migrations')).find(f => f.includes('188a4ea9'))!}`);
const between = (text: string, start: string, end: string) => { const i = text.indexOf(start); if (i < 0) throw new Error(`missing ${start}`); return text.slice(i, text.indexOf(end, i) + end.length); };
const without = (text: string, markers: string[]) => text.split('\n').filter(l => !markers.some(m => l.includes(m))).join('\n');

describe('matching migration: replaced functions change only the intended lines', () => {
  it('samtal_a9_candidates: only the street key and the address branch; every branch stays scoped to the company', () => {
    const start = 'CREATE OR REPLACE FUNCTION public.samtal_a9_candidates(';
    const before = between(current, start, 'END $$;'), after = between(sql, start, 'END $$;');
    const changed = ['DECLARE c samtal_calls;', ' -- The street', ' st:=', ' sk:=', ' -- or without the town', '  -- Addresses:', "AND st<>''", "AND sn<>''"];
    expect(without(after, changed)).toBe(without(before, changed));
    expect(after).toContain("sn:=trim(substring(sk from '^[^0-9]*')); sno:=substring(sk from '[0-9]+');");
    const branches = after.split('\n').filter(l => l.startsWith('  (SELECT '));
    expect(branches).toHaveLength(3);
    for (const b of branches) expect(b).toMatch(/WHERE (x\.)?company_id=p_company AND/);
  });
  it('samtal_a10_handoff: a new customer needs a name and an address or phone; without an address only name AND phone reuse a customer', () => {
    const start = 'CREATE OR REPLACE FUNCTION public.samtal_a10_handoff(';
    const before = between(current, start, 'END $function$;'), after = between(sql, start, 'END $function$;');
    const changed = ['IF n IS NULL OR a IS NULL', '-- A new customer needs a name', '(samtal_a9_text(name)=samtal_a9_text(n) AND', 'SELECT id INTO cust FROM customers WHERE id=candidates[1]', '-- The one existing customer is reused'];
    expect(without(after, changed)).toBe(without(before, changed));
    expect(after).toContain("IF n IS NULL OR a IS NULL AND ph IS NULL OR length(n)>200 OR length(coalesce(a,''))>200 THEN RETURN jsonb_build_object('status','identity_required'); END IF;");
    expect(after).toContain('a IS NULL AND samtal_a9_phone(phone)=ph);');
  });
  it('changes no table, policy or grant', () => {
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) (TABLE|POLICY)\b|\bGRANT\b|\bREVOKE\b/);
  });
});
