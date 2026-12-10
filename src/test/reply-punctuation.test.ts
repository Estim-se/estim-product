// AI-written customer replies use natural punctuation instead of dashes
// (supabase/functions/_shared/reply-punctuation.ts): a pause dash becomes "!", "." or ",", a hyphen stays where it is
// needed, and links, the signature, the customer's own reference and the amounts the guard rails read are untouched.
import { describe, expect, it } from "vitest";
import { normaliseReplyDashes } from "../../supabase/functions/_shared/reply-punctuation";
import { findUnknownAmounts } from "../../supabase/functions/_shared/amounts";
import { verifiedReplyKind } from "../../supabase/functions/_shared/reply-safety";

describe("normaliseReplyDashes", () => {
  it("writes a price range with a hyphen and keeps the digits and spacing", () => {
    expect(normaliseReplyDashes("Det blir ca 5 000–6 000 kr inkl. moms.")).toBe("Det blir ca 5 000-6 000 kr inkl. moms.");
    expect(normaliseReplyDashes("ca 5\u00a0000 – 6\u00a0000 kr")).toBe("ca 5\u00a0000 - 6\u00a0000 kr");
  });

  it.each([
    ["Hej - tack för din förfrågan!", "Hej! Tack för din förfrågan."],
    ["Hej — tack för din förfrågan!", "Hej! Tack för din förfrågan."],
    ["Hej Anna – tack för bilderna. Hur gammal är elcentralen?", "Hej Anna! Tack för bilderna. Hur gammal är elcentralen?"],
    ["Absolut - vi kan hjälpa dig.", "Absolut, vi kan hjälpa dig."],
    ["Det låter bra - när passar det?", "Det låter bra. När passar det?"],
    ["Tack—vi tittar på det.", "Tack, vi tittar på det."],
    ["Vi kan – om du vill – komma förbi.", "Vi kan, om du vill, komma förbi."],
    ["Tack för bilderna.\nAbsolut – det ser bra ut!", "Tack för bilderna.\nAbsolut, det ser bra ut!"],
  ])("writes a pause dash as ordinary punctuation: %s", (before, after) => {
    expect(normaliseReplyDashes(before)).toBe(after);
  });

  it.each([
    "Det blir ca 5 000 - 6 000 kr inkl. moms.",
    "Totalt - 5 000 kr.",
    "Vi kommer kl 8 - 10.",
    "Vi byter el-centralen och drar ROT-avdrag.",
    "Det gäller inne- och utebelysning.",
    "Frågor:\n- Vilket rum gäller det?\n- Hur många uttag?",
    "Modell WDE-002212 passar.",
  ])("keeps a hyphen that is needed: %s", (text) => {
    expect(normaliseReplyDashes(text)).toBe(text);
  });

  it("returns text without such dashes unchanged", () => {
    const text = "Hej Anna! Hur gammal är el-centralen? Ca 5 000-6 000 kr.";
    expect(normaliseReplyDashes(text, ["Firma – AB"])).toBe(text);
  });

  it("leaves links as written", () => {
    const text = "Se https://example.se/produkt–a—b?x=1 – den passar. Även www.example.se/a–b.";
    expect(normaliseReplyDashes(text)).toBe("Se https://example.se/produkt–a—b?x=1 - den passar. Även www.example.se/a–b.");
  });

  it("leaves the signature and the customer's reference as written", () => {
    const sig = "Anna – Elfirman i Borås AB";
    const ref = "Schneider Exxact WDE–002212";
    const text = `Hej — vi monterar ${ref} – ca 1 000–2 000 kr.\n\n${sig}`;
    expect(normaliseReplyDashes(text, [sig, null, ref])).toBe(
      `Hej! Vi monterar ${ref} - ca 1 000-2 000 kr.\n\n${sig}`,
    );
  });

  it("handles overlapping kept strings and empty ones", () => {
    const text = "A – B – C";
    expect(normaliseReplyDashes(text, ["A – B", "– B –", "", undefined])).toBe("A – B – C");
  });
});

describe("existing checks read the normalised text the same way", () => {
  it("finds the same amounts in a range written with either dash", () => {
    const before = "Det blir ca 5 000–6 000 kr, efter ROT 3 500—4 200 kr.";
    const after = normaliseReplyDashes(before);
    expect(after).toBe("Det blir ca 5 000-6 000 kr, efter ROT 3 500-4 200 kr.");
    expect(findUnknownAmounts(after, null)).toEqual(findUnknownAmounts(before, null));
    expect(findUnknownAmounts(after, null)).toEqual([5000, 6000, 3500, 4200]);
  });

  it("does not change what the reply-safety check verifies", () => {
    const sig = "Elfirman i Borås AB";
    const input = {
      signature: sig, latestCustomer: "Vi vill byta elcentralen i huset.", followUpQuestions: 1,
      recommendedAction: "fragor", warnings: 0, needsReview: false, attachments: 0, documents: 0,
    };
    const question = `Hej Anna! Tack för din förfrågan. Hur gammal är elcentralen?\n\n${sig}`;
    expect(normaliseReplyDashes(question, [sig])).toBe(question);
    expect(verifiedReplyKind({ ...input, text: question })).toBe("fraga");
    const priced = normaliseReplyDashes(`Hej! Det blir ca 5 000–6 000 kr.\n\n${sig}`, [sig]);
    expect(verifiedReplyKind({ ...input, text: priced })).toBeNull();
  });
});
