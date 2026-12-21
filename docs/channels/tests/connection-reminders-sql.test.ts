// PGlite checks of docs/inbox/connection-reminders.sql (IP-C, flag IP_NOTIFY_RULES, part email): one daily cron job that
// posts to the reminders route with the Vault secret, one secret created once, safe to run again, and a rollback that
// removes both. pg_cron, pg_net and Vault are stubbed with the columns and functions the file uses.
// Synthetic data only. Kept outside default discovery until the SQL is applied.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/inbox/connection-reminders.sql");
const undo = file("docs/inbox/connection-reminders-rollback.sql");
// The extensions exist in production; here they are stubbed below.
const runnable = (text: string) => text.split("\n").filter((l) => !/^CREATE EXTENSION/.test(l)).join("\n");

const STUBS = `
CREATE SCHEMA extensions; CREATE SCHEMA vault; CREATE SCHEMA cron;
CREATE FUNCTION extensions.gen_random_bytes(n integer) RETURNS bytea LANGUAGE sql AS $$
  SELECT decode(substr(md5(random()::text) || md5(random()::text) || md5(random()::text) || md5(random()::text), 1, n * 2), 'hex') $$;
CREATE TABLE vault.secrets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, secret text, description text);
CREATE VIEW vault.decrypted_secrets AS SELECT name, secret AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(p_secret text, p_name text, p_description text) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO vault.secrets(name, secret, description) VALUES (p_name, p_secret, p_description) RETURNING id $$;
CREATE TABLE cron.job(jobid bigserial PRIMARY KEY, jobname text, schedule text, command text);
CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO cron.job(jobname, schedule, command) VALUES (p_name, p_schedule, p_command) RETURNING jobid $$;
CREATE FUNCTION cron.unschedule(p_jobid bigint) RETURNS boolean LANGUAGE sql AS $$
  DELETE FROM cron.job WHERE jobid = p_jobid RETURNING true $$;
-- An unrelated job and secret that must survive.
SELECT cron.schedule('inbox-notify-worker', '* * * * *', 'SELECT 1');
SELECT vault.create_secret('keep', 'inbox_notify_worker_secret', '');
`;

let db: PGlite;
const jobs = async () => (await db.query<{ jobname: string; schedule: string; command: string }>("SELECT jobname, schedule, command FROM cron.job ORDER BY jobid")).rows;
const secrets = async () => (await db.query<{ name: string; secret: string }>("SELECT name, secret FROM vault.secrets ORDER BY name")).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STUBS);
}, 60_000);

describe("connection reminders SQL", () => {
  it("adds only a secret and a cron job (no table or function)", () => {
    expect(sql).not.toMatch(/CREATE (OR REPLACE )?(TABLE|FUNCTION|VIEW|TRIGGER|POLICY)/i);
    expect(sql).not.toMatch(/[0-9a-f]{64}/);
  });

  it("schedules one daily job posting to the reminders route with the Vault secret, also when run again", async () => {
    await db.exec(runnable(sql));
    const first = (await secrets()).find((s) => s.name === "connection_reminders_worker_secret")!;
    expect(first.secret).toMatch(/^[0-9a-f]{64}$/);
    await db.exec(runnable(sql));
    const mine = (await jobs()).filter((j) => j.jobname === "connection-reminders-worker");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.schedule).toBe("0 7 * * *");
    expect(mine[0]!.command).toContain("'/api/public/connection-reminders-worker'");
    expect(mine[0]!.command).toContain("'x-estim-connection-reminders-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'connection_reminders_worker_secret')");
    expect(mine[0]!.command).toContain("'estim_app_url'");
    // Re-running keeps the same secret.
    expect((await secrets()).find((s) => s.name === "connection_reminders_worker_secret")!.secret).toBe(first.secret);
    expect((await jobs()).map((j) => j.jobname)).toEqual(["inbox-notify-worker", "connection-reminders-worker"]);
  });

  it("the route and the file use the same header and secret names", () => {
    const route = file("src/routes/api/public/connection-reminders-worker.ts");
    expect(route).toContain("'x-estim-connection-reminders-secret'");
    expect(route).toContain("'CONNECTION_REMINDERS_WORKER_SECRET'");
    expect(sql).toContain("CONNECTION_REMINDERS_WORKER_SECRET");
  });

  it("the rollback removes the job and the secret, and nothing else", async () => {
    await db.exec(undo);
    await db.exec(undo);
    expect((await jobs()).map((j) => j.jobname)).toEqual(["inbox-notify-worker"]);
    expect((await secrets()).map((s) => s.name)).toEqual(["inbox_notify_worker_secret"]);
  });
});
