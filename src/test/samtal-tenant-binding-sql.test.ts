// estim Samtal tenant binding (docs/samtal/samtal-tenant-binding.sql, prepared, not applied): the shape of the proposal.
// Reads files only; its behaviour is proven in the opt-in suite (docs/samtal/tests/samtal-tenant-binding.test.ts).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '../../docs/samtal/samtal-tenant-binding.sql'), 'utf8').replace(/\r\n/g, '\n');
const body = (name: string) => { const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`); if (i < 0) throw new Error(`missing ${name}`); return sql.slice(i, sql.indexOf('END $$;', i)); };

describe('tenant binding proposal', () => {
  it('changes no table, column, policy or grant', () => {
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) (TABLE|POLICY)\b|\bGRANT\b|\bREVOKE\b|\bADD COLUMN\b/);
  });
  it('no provider is trusted without a verified source: the old early exit for unregistered providers is gone', () => {
    const f = body('samtal_enforce_provider_binding');
    expect(f).not.toContain('samtal_webhook_providers');
    expect(f).toContain("SELECT * INTO b FROM samtal_call_bindings WHERE provider = NEW.provider AND provider_call_id = NEW.provider_call_id;");
    // The only exceptions are the two in-app test sources, each with its own company check.
    expect(f.match(/NEW\.provider = '[a-z_]+'/g)).toEqual(["NEW.provider = 'manuell_test'", "NEW.provider = 'estim_app'"]);
    expect(f).toContain('i.revoked_at IS NULL');
    expect(f).toContain("RAISE EXCEPTION 'samtal_call_identity_immutable'");
  });
  it('every trigger is recreated idempotently, and the binding trigger also watches kind', () => {
    for (const t of ['samtal_calls_provider_binding', 'samtal_numbers_not_shared', 'samtal_shared_numbers_unassigned'])
      expect(sql.indexOf(`DROP TRIGGER IF EXISTS ${t} `)).toBeLessThan(sql.indexOf(`CREATE TRIGGER ${t} `));
    expect(sql).toContain('BEFORE INSERT OR UPDATE OF company_id, user_id, number_id, provider, provider_call_id, kind');
  });
});
