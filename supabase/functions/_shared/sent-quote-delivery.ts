// Shared helper for reading a sent quote snapshot on an approved outgoing message (M2, flag QUOTE_DELIVERY).
// Used by email-send and WhatsApp deliverDocumentReply. Never used for automatic AI replies.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { safeCompanyPath } from "./manual-attachments.ts";
import type { QuoteEmailCardSnapshot } from "./quote-email-card.ts";

export const QUOTE_PDF_BUCKET = "quote-pdfs";

export interface SentQuoteRecord {
  id: string;
  quoteNr: string;
  quoteVersion: number;
  prisform: "fast" | "ungefar";
  pdfPath: string;
  tokenHash: string;
  snapshot: QuoteEmailCardSnapshot;
}

export function isQuoteDeliveryEnabled(flagValue: string | undefined | null): boolean {
  const v = (flagValue ?? "").trim().toLowerCase();
  return v === "true" || v === "1";
}

export function isQuotePortalEnabled(flagValue: string | undefined | null): boolean {
  const v = (flagValue ?? "").trim().toLowerCase();
  return v === "true" || v === "1";
}

/** Verifies an https://<host>/offert/<64-hex> URL matches the DB row's SHA-256 token_hash. */
export async function verifyPortalUrlMatchesHash(url: unknown, expectedHash: string): Promise<string | null> {
  if (typeof url !== "string" || !expectedHash || !/^[0-9a-f]{64}$/.test(expectedHash)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const match = parsed.pathname.match(/^\/offert\/([0-9a-f]{64})$/);
  if (!match) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(match[1]!));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex === expectedHash ? parsed.toString() : null;
}

export function sentQuoteFilename(quoteNr: string, prisform: "fast" | "ungefar"): string {
  const clean = quoteNr.replace(/[^A-Za-z0-9_-]/g, "") || "utkast";
  return `${prisform === "fast" ? "Offert" : "Prisuppskattning"}-${clean}.pdf`;
}

const missingTable = (code: unknown) => code === "42P01" || code === "PGRST205";

/** Loads the sent_quotes row for one approved message. ok:false on lookup/validation error (fail-closed). */
export async function loadSentQuoteForMessage(
  db: SupabaseClient,
  companyId: string,
  messageId: string,
): Promise<{ ok: true; quote: SentQuoteRecord | null } | { ok: false }> {
  const res = await db
    .from("sent_quotes")
    .select("id,quote_nr,quote_version,prisform,pdf_path,token_hash,snapshot")
    .eq("company_id", companyId)
    .eq("message_id", messageId)
    .maybeSingle();
  if (res.error) {
    return missingTable((res.error as { code?: unknown }).code) ? { ok: true, quote: null } : { ok: false };
  }
  if (!res.data) return { ok: true, quote: null };
  const r = res.data as Record<string, unknown>;
  const id = r["id"];
  const quoteNr = r["quote_nr"];
  const quoteVersion = r["quote_version"];
  const prisform = r["prisform"];
  const pdfPath = r["pdf_path"];
  const tokenHash = typeof r["token_hash"] === "string" ? r["token_hash"] : "";
  const snapshot = r["snapshot"];
  if (
    typeof id !== "string" ||
    typeof quoteNr !== "string" ||
    typeof quoteVersion !== "number" ||
    (prisform !== "fast" && prisform !== "ungefar") ||
    typeof pdfPath !== "string" ||
    !safeCompanyPath(companyId, pdfPath) ||
    !snapshot ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    quote: {
      id,
      quoteNr,
      quoteVersion,
      prisform,
      pdfPath,
      tokenHash,
      snapshot: snapshot as QuoteEmailCardSnapshot,
    },
  };
}
