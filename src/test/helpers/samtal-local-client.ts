// Shared by the Samtal tenant-isolation tests: the local Supabase stand-in from samtal-ring-estim-e2e.test.ts (service
// role over a disposable local PostgreSQL; rows come back as JSON as PostgREST returns them). No network.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/samtal/db-types';
import { scalar, type LocalSession } from './samtal-postgres-local';


// A local stand-in for the Supabase client over the disposable database (service role), with the builder calls the
// worker uses: select/eq/neq/in/limit/order/insert/update/single/maybeSingle and head counts.
export function localClient(db: LocalSession): SupabaseClient<Database> {
  const identifier = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error('invalid_local_identifier'); return s; };
  const api = {
    async rpc(name: string, args: Record<string, unknown> = {}) {
      identifier(name); const keys = Object.keys(args); keys.forEach(identifier);
      try {
        const set = await scalar<boolean>(db, 'SELECT proretset AS v FROM pg_proc WHERE proname=$1 LIMIT 1', [name]);
        const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')})`, params = keys.map(k => args[k]);
        if (set) return { data: (await db.query(`SELECT * FROM ${call}`, params)).rows, error: null };
        return { data: await scalar<unknown>(db, `SELECT ${call} AS v`, params), error: null };
      } catch (error) { return { data: null, error }; }
    },
    from(table: string) {
      identifier(table);
      const orderBy: string[] = [];
      let columns = '*', limit: number | undefined, count = false, inserted: Record<string, unknown>[] | undefined, updated: Record<string, unknown> | undefined;
      const filters: { sql: string; values: unknown[] }[] = [];
      const run = async (single = false) => {
        try {
          const values: unknown[] = [];
          const where = filters.map(f => { let i = 0; return f.sql.replace(/\?/g, () => { values.push(f.values[i++]); return `$${values.length}`; }); }).join(' AND ');
          if (inserted) {
            const rows: unknown[] = [];
            for (const row of inserted) { const keys = Object.keys(row); keys.forEach(identifier); const r = await db.query<{ row: unknown }>(`WITH x AS (INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING ${columns}) SELECT to_jsonb(x) AS row FROM x`, keys.map(k => row[k])); rows.push(r.rows[0]?.row); }
            return { data: single ? rows[0] ?? null : rows, error: null };
          }
          // Rows come back as JSON, as PostgREST returns them: dates and timestamps are text, never Date objects.
          if (updated) {
            const keys = Object.keys(updated); keys.forEach(identifier);
            const set = keys.map((k, i) => `${k}=$${values.length + i + 1}`).join(',');
            const r = await db.query<{ row: unknown }>(`WITH x AS (UPDATE ${table} SET ${set}${where ? ' WHERE ' + where : ''} RETURNING ${columns}) SELECT to_jsonb(x) AS row FROM x`, [...values, ...keys.map(k => updated![k])]);
            const rows = r.rows.map(x => x.row);
            return { data: single ? rows[0] ?? null : rows, error: null };
          }
          const r = await db.query<{ row: unknown }>(`SELECT to_jsonb(x) AS row FROM (SELECT ${columns} FROM ${table}${where ? ' WHERE ' + where : ''}${orderBy.length ? ` ORDER BY ${orderBy.join(',')}` : ''}${limit === undefined ? '' : ` LIMIT ${limit}`}) x`, values);
          const rows = r.rows.map(x => x.row);
          return { data: single ? rows[0] ?? null : rows, error: null, ...(count ? { count: rows.length } : {}) };
        } catch (error) { return { data: null, error }; }
      };
      const q = {
        select(c: string, options?: { count?: string; head?: boolean }) { c.split(',').forEach(x => identifier(x.trim())); columns = c; count = !!options?.count; return q; },
        eq(c: string, v: unknown) { filters.push({ sql: `${identifier(c)}=?`, values: [v] }); return q; },
        neq(c: string, v: unknown) { filters.push({ sql: `${identifier(c)}<>?`, values: [v] }); return q; },
        // One placeholder per value: the local session sends objects (and arrays) as JSON.
        in(c: string, v: unknown[]) { filters.push(v.length ? { sql: `${identifier(c)} IN (${v.map(() => '?').join(',')})`, values: v } : { sql: 'false', values: [] }); return q; },
        order(c: string, o?: { ascending?: boolean }) { orderBy.push(`${identifier(c)}${o?.ascending === false ? ' DESC' : ''}`); return q; },
        limit(n: number) { limit = n; return q; },
        insert(rows: Record<string, unknown> | Record<string, unknown>[]) { inserted = Array.isArray(rows) ? rows : [rows]; return q; },
        update(values: Record<string, unknown>) { updated = values; return q; },
        single() { return run(true); }, maybeSingle() { return run(true); },
        then(a: unknown, b: unknown) { return run().then(a as Parameters<Promise<unknown>['then']>[0], b as Parameters<Promise<unknown>['then']>[1]); },
      };
      return q;
    },
    storage: { from() { throw new Error('real_storage_not_available'); } },
  };
  return api as unknown as SupabaseClient<Database>;
}
