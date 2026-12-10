// W1 phase B proposal (docs/channels/whatsapp-uncertain-delivery.sql, prepared, not applied): each replaced function is
// the current migration text with only the intended lines changed; no table, policy or constraint changes, and Dennis's
// channel auto-reply function is described, not copied. Reads files only.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const sql = readFileSync(resolve(root, 'docs/channels/whatsapp-uncertain-delivery.sql'), 'utf8').replace(/\r\n/g, '\n');
const migrations = readdirSync(resolve(root, 'supabase/migrations')).sort().map(f => readFileSync(resolve(root, 'supabase/migrations', f), 'utf8').replace(/\r\n/g, '\n')).join('\n');
function current(name: string) {
  const all = [...migrations.matchAll(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION (?:public\\.)?${name}\\(`, 'g'))];
  const start = all.at(-1)!.index!;
  const body = migrations.slice(start);
  const tag = /AS (\$\w*\$)/.exec(body)![1]!;
  return body.slice(0, body.indexOf(tag, body.indexOf(tag) + tag.length) + tag.length);
}
function proposed(name: string) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  return sql.slice(start, sql.indexOf('END $$', start) + 'END $$'.length);
}
const without = (text: string, markers: string[]) => text.split('\n').filter(line => !markers.some(m => line.includes(m))).join('\n');

describe('WhatsApp uncertain-delivery SQL proposal', () => {
  it('estim_prepare_send only gains the uncertain-delivery block', () => {
    const changed = ['-- W1: an uncertain WhatsApp delivery', "delivery_status='uncertain'"];
    expect(without(proposed('estim_prepare_send'), changed)).toBe(without(current('estim_prepare_send'), changed));
    expect(proposed('estim_prepare_send')).toContain("RAISE EXCEPTION 'Uncertain delivery'");
  });
  it('estim_prepare_auto_send only treats uncertain like sending', () => {
    expect(proposed('estim_prepare_auto_send').replace("delivery_status IN ('sending','uncertain')", "delivery_status='sending'")).toBe(current('estim_prepare_auto_send'));
  });
  it('new functions are WhatsApp-only, company-scoped and never retry; the uncertain marker is server-only', () => {
    expect(proposed('estim_mark_send_uncertain')).toContain("IF m.channel IS DISTINCT FROM 'wa' THEN RAISE EXCEPTION 'WhatsApp only'");
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.estim_mark_send_uncertain(uuid,text,text) TO service_role;');
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.estim_mark_send_uncertain[^;]*authenticated/);
    expect(proposed('estim_resolve_delivery')).toContain("company_id=cid AND channel='wa' AND delivery_status='uncertain'");
  });
  it('cannot be applied as-is: it lives outside supabase/migrations and its first statement aborts', () => {
    const firstStatement = sql.split('\n').find(line => line.trim() && !line.trim().startsWith('--'));
    expect(firstStatement).toBe("DO $$ BEGIN RAISE EXCEPTION 'docs/channels/whatsapp-uncertain-delivery.sql is a proposal: do not apply as-is'; END $$;");
    expect(readdirSync(resolve(root, 'supabase/migrations')).some(f => readFileSync(resolve(root, 'supabase/migrations', f), 'utf8').includes('estim_mark_send_uncertain'))).toBe(false);
  });
  it('changes no table, column, policy or constraint, and does not copy the channel auto-reply function', () => {
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) (TABLE|POLICY)\b|\bADD COLUMN\b|\bCONSTRAINT\b/);
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_prepare_send');
    expect(sql).not.toContain('estim_finish_send(');
  });
});
