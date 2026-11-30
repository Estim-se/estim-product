// System mode for nylas-connect: the app's server disconnects a company's mailbox when a platform admin deactivates
// the company (app flag DEACTIVATION_DISCONNECTS_EMAIL, off by default), or retries that later from the admin panel.
// Only "disconnect" is possible here. The key must match INTERNAL_FUNCTION_KEY; the company id and the acting admin
// come from our own server, which has checked that the caller is a platform admin. The company may already be
// deactivated, so requireSystem (active companies only) is not used. The disconnect itself is the same
// disconnectConnection the owner's "Koppla från" button runs: the provider must confirm the revoke, an id another
// company still references is never revoked, and the row is marked 'revoked'.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { json } from "./cors.ts";
import { disconnectConnection, type DisconnectResult } from "./connection-binding.ts";
import { systemKeyValid } from "./system-auth.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SystemDisconnectDeps {
  keyValid?: (req: Request) => boolean;
  disconnect?: (db: SupabaseClient, companyId: string, userId: string) => Promise<DisconnectResult>;
}

/** Handles a request that carries x-internal-key. The database client is created only after the key is accepted. */
export async function handleSystemDisconnect(req: Request, openDb: () => SupabaseClient, deps: SystemDisconnectDeps = {}): Promise<Response> {
  if (!(deps.keyValid ?? systemKeyValid)(req)) return json({ error: "Åtkomst nekad." }, 401);
  const input = await req.json().catch(() => null) as Record<string, unknown> | null;
  const companyId = typeof input?.company_id === "string" ? input.company_id : "";
  const actor = typeof input?.actor === "string" ? input.actor : "";
  if (input?.action !== "disconnect" || !UUID_RE.test(companyId) || !UUID_RE.test(actor)) return json({ error: "Ogiltig begäran." }, 400);
  const db = openDb();
  const company = await db.from("companies").select("id").eq("id", companyId).maybeSingle();
  if (company.error) { console.error("[nylas-connect] system disconnect failed: company lookup", company.error.code ?? "unknown"); return json({ error: "Något gick fel. Försök igen." }, 500); }
  if (!company.data) return json({ error: "Företaget finns inte." }, 404);
  const result = await (deps.disconnect ?? disconnectConnection)(db, companyId, actor);
  return result.ok ? json({ ok: true }) : json({ error: result.error }, result.status);
}
