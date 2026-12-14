// REPLY_DEFER_OK (parts email and whatsapp; supabase/functions/_shared/reply-safety.ts): a reply that only says the
// company will come back, without a time, day, date, booking or amount, counts as an acknowledgement. Without the
// option every such reply stays manual, exactly as before.
import { describe, expect, it } from "vitest";
import { verifiedReplyKind, type ReplySafetyInput } from "../../supabase/functions/_shared/reply-safety";
import { FEATURE_FLAGS } from "../../supabase/functions/_shared/feature-flag";

const SIG = "Elfirman i Borås AB";
const base: ReplySafetyInput = {
  text: "", signature: SIG, latestCustomer: "Vad kostar det ungefär?", followUpQuestions: 0, recommendedAction: "offert",
  warnings: 0, needsReview: false, attachments: 0, documents: 0,
};
const kind = (text: string, over: Partial<ReplySafetyInput> = {}) => verifiedReplyKind({ ...base, text: `${text}\n\n${SIG}`, ...over });

const CLOSING = "Tack, nu har jag det jag behöver! Jag går igenom underlaget och återkommer med pris eller eventuella frågor.";

describe("coming back later", () => {
  it.each([
    CLOSING,
    "Hej Anna! Tack, nu har vi allt vi behöver. Vi återkommer med en offert så snart vi har gått igenom underlaget.",
    "Vi tittar på det och hör av oss med besked.",
    "Jag återkommer med pris.",
  ])("is an acknowledgement with the option, even after a price question: %s", (text) => {
    expect(kind(text, { allowDefer: true })).toBe("kvittens");
  });

  it("stays manual without the option", () => {
    expect(kind(CLOSING)).toBeNull();
    expect(kind("Jag återkommer med pris.")).toBeNull();
  });

  it.each([
    "Jag återkommer med pris i morgon.",
    "Vi återkommer på tisdag med offerten.",
    "Jag återkommer med pris, det blir runt 5000 kr.",
    "Vi återkommer med pris. Vi kommer på måndag kl 8.",
    "Vi återkommer och bokar en tid.",
    "Jag återkommer med pris. Ni kan göra det själva.",
  ])("still stops a time, an amount, a booking or advice: %s", (text) => {
    expect(kind(text, { allowDefer: true })).toBeNull();
  });

  it("keeps the other guards: warnings, review and attachments still mean manual", () => {
    expect(kind(CLOSING, { allowDefer: true, warnings: 1 })).toBeNull();
    expect(kind(CLOSING, { allowDefer: true, needsReview: true })).toBeNull();
    expect(kind(CLOSING, { allowDefer: true, attachments: 1 })).toBeNull();
  });

  it("is a flag with both channel parts", () => {
    expect(FEATURE_FLAGS.REPLY_DEFER_OK.parts).toEqual(["email", "whatsapp"]);
  });
});

describe("write-reply", () => {
  it("reads the flag per company and channel and passes it as an option", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/write-reply/index.ts"), "utf8");
    expect(src).toContain('featureChannelsForCompany(flagEnv, db, companyId, "REPLY_DEFER_OK")');
    expect(src).toMatch(/verifiedReplyKind\(\{[\s\S]*allowDefer,[\s\S]*\}\)/);
  });
});
