// Complete repository schema is applied only inside disposable local PostgreSQL with network stubs.
import {describe,it,expect} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {disposableSamtalPostgres,scalar} from './helpers/samtal-postgres-local';
const read=(name:string)=>readFileSync(path.resolve(process.cwd(),name),'utf8');
const withoutPlatformExtensions=(sql:string)=>sql.replace(/^CREATE EXTENSION IF NOT EXISTS (pg_cron|pg_net)[^;]*;/gm,'');
// SQL that production got from docs/ outside supabase/migrations, applied before the first migration that builds on it,
// so the local schema follows production. The price guard migration changes functions the auto-reply module created.
const APPLIED_OUTSIDE_MIGRATIONS: Record<string,string[]>={
 '20261209150535_18d88da5-dfdf-4e2e-bc7c-8537f564a7f6.sql':['docs/channels/channel-autoreply-runtime.sql','docs/channels/channel-autoreply-timing.sql'],
 '20261210094631_473dbace-297c-493e-93f9-b9daad13a511.sql':['docs/access/manual-company-delete.sql'],
};
// The migration that applied docs/channels/rot-room.sql replaces public.estim_quote on purpose: it also saves rot_room,
// the signature is unchanged and a payload without rotRoom gives today's result (docs/channels/tests/rot-room-sql.test.ts).
const QUOTE_REPLACED_BY='20261214122908_74805c70-5dd1-4e99-8ebb-e7410c39c3ea.sql';
describe('A10 complete local schema compatibility',()=>{
 it('applies committed migrations once and preserves the shared quote function through Samtal integration',async()=>{
  const pg=await disposableSamtalPostgres('priority-1-coordinated-v2.sql');
  try{
   await pg.admin.exec('DROP SCHEMA public CASCADE;DROP SCHEMA auth CASCADE;DROP SCHEMA storage CASCADE;CREATE SCHEMA public;');
   await pg.admin.exec(read('docs/samtal/a7-local-platform-stubs.sql'));
   await pg.admin.exec('SET session_replication_role=replica;');
   const quoteDefinition=()=>scalar<string>(pg.admin,"SELECT md5(pg_get_functiondef('public.estim_quote(uuid,jsonb)'::regprocedure)) AS v");
   let before: string | undefined;
   let untilReplacement: string | undefined;
   let afterReplacement: string | undefined;
   for(const file of readdirSync(path.resolve(process.cwd(),'supabase/migrations')).filter(f=>f.endsWith('.sql')).sort()){
    if(file==='20261127103059_cfa259f8-3c44-4878-8f3a-195a23ae1e78.sql')before=await quoteDefinition();
    if(file===QUOTE_REPLACED_BY)untilReplacement=await quoteDefinition();
    for(const doc of APPLIED_OUTSIDE_MIGRATIONS[file]??[])await pg.admin.exec(withoutPlatformExtensions(read(doc)));
    await pg.admin.exec(withoutPlatformExtensions(read(`supabase/migrations/${file}`)));
    if(file===QUOTE_REPLACED_BY)afterReplacement=await quoteDefinition();
   }
   await pg.admin.exec('SET session_replication_role=origin;');
   expect(before).toBeDefined();
   expect(untilReplacement).toBe(before);
   expect(afterReplacement).not.toBe(before);
   expect(await quoteDefinition()).toBe(afterReplacement);
   expect(await scalar<boolean>(pg.admin,"SELECT has_function_privilege('authenticated','public.samtal_a10_commit_quote(uuid,uuid,integer,jsonb,uuid,text)','EXECUTE') AS v")).toBe(true);
   expect(await scalar<boolean>(pg.admin,"SELECT has_table_privilege('authenticated','public.samtal_a10_handoffs','INSERT') AS v")).toBe(false);
   expect(await scalar<boolean>(pg.admin,"SELECT has_table_privilege('anon','public.samtal_a10_handoffs','SELECT') AS v")).toBe(false);
  }finally{await pg.close();}
 },180000);
});
