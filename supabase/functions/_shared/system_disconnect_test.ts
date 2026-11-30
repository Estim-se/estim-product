// Run with:  deno test --allow-env supabase/functions/_shared/system_disconnect_test.ts
// nylas-connect's system disconnect (system-disconnect.ts) against the in-memory fake database; the disconnect
// itself is the shared disconnectConnection, stubbed here and tested in connection_binding_test.ts.
function assertEquals(a: unknown, b: unknown, msg = "") { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg} expected ${y} but got ${x}`); }
import { asClient, FakeDb } from "./test-db.ts";
import { handleSystemDisconnect } from "./system-disconnect.ts";
import { systemKeyValid } from "./system-auth.ts";
import type { DisconnectResult } from "./connection-binding.ts";

const C1 = "11111111-1111-4111-8111-111111111111", ADMIN = "22222222-2222-4222-8222-222222222222";
const KEY = "k".repeat(40);

function request(body: unknown, key: string | null = KEY): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key !== null) headers["x-internal-key"] = key;
  return new Request("https://x/nylas-connect", { method: "POST", headers, body: JSON.stringify(body) });
}
function setup(result: DisconnectResult = { ok: true }) {
  const db = new FakeDb({ tables: { companies: [{ id: C1, active: false }] } });
  const calls: string[] = [];
  let opened = 0;
  const deps = { disconnect: (_db: unknown, cid: string, actor: string) => { calls.push(`${cid}/${actor}`); return Promise.resolve(result); } };
  const open = () => { opened++; return asClient(db); };
  return { calls, deps, open, opened: () => opened };
}

Deno.test("system disconnect: a deactivated company's mailbox is disconnected with the acting admin recorded", async () => {
  Deno.env.set("INTERNAL_FUNCTION_KEY", KEY);
  const s = setup();
  const res = await handleSystemDisconnect(request({ action: "disconnect", company_id: C1, actor: ADMIN }), s.open, s.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true });
  assertEquals(s.calls, [`${C1}/${ADMIN}`]);
});

Deno.test("system disconnect: a wrong, short or missing key is refused before the database is opened", async () => {
  for (const [key, configured] of [["wrong".repeat(10), KEY], [KEY, "short"], [null, KEY]] as const) {
    Deno.env.set("INTERNAL_FUNCTION_KEY", configured);
    const s = setup();
    const res = await handleSystemDisconnect(request({ action: "disconnect", company_id: C1, actor: ADMIN }, key), s.open, s.deps);
    assertEquals(res.status, 401, String(key));
    assertEquals(s.opened(), 0);
    assertEquals(s.calls, []);
  }
});

Deno.test("system disconnect: only disconnect, with a company and an actor that are ids", async () => {
  Deno.env.set("INTERNAL_FUNCTION_KEY", KEY);
  for (const body of [{ action: "start", company_id: C1, actor: ADMIN }, { action: "disconnect", company_id: "c1", actor: ADMIN }, { action: "disconnect", company_id: C1 }, null]) {
    const s = setup();
    const res = await handleSystemDisconnect(request(body), s.open, s.deps);
    assertEquals(res.status, 400, JSON.stringify(body));
    assertEquals(s.calls, []);
  }
});

Deno.test("system disconnect: an unknown company is refused; a provider that does not confirm is passed on", async () => {
  Deno.env.set("INTERNAL_FUNCTION_KEY", KEY);
  const missing = setup();
  const gone = await handleSystemDisconnect(request({ action: "disconnect", company_id: "33333333-3333-4333-8333-333333333333", actor: ADMIN }), missing.open, missing.deps);
  assertEquals(gone.status, 404);
  assertEquals(missing.calls, []);
  const failing = setup({ ok: false, status: 502, error: "Kunde inte koppla från hos leverantören. Försök igen." });
  const res = await handleSystemDisconnect(request({ action: "disconnect", company_id: C1, actor: ADMIN }), failing.open, failing.deps);
  assertEquals(res.status, 502);
});

Deno.test("systemKeyValid checks only the key", () => {
  Deno.env.set("INTERNAL_FUNCTION_KEY", KEY);
  assertEquals(systemKeyValid(request({}, KEY)), true);
  assertEquals(systemKeyValid(request({}, KEY + "x")), false);
  assertEquals(systemKeyValid(request({}, null)), false);
});
