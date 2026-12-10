// The shared automatic-reply policy's reply check (supabase/functions/_shared/reply-safety.ts): which AI drafts are a
// plain clarification question or a simple acknowledgement, on every channel. Everything else must be null (manual).
import { describe, expect, it } from "vitest";
import {
  verifiedReplyKind,
  type ReplySafetyInput,
} from "../../supabase/functions/_shared/reply-safety";

const SIG = "Elfirman i Borås AB";
const base: ReplySafetyInput = {
  text: "",
  signature: SIG,
  latestCustomer: "Vi vill byta elcentralen i huset.",
  followUpQuestions: 2,
  recommendedAction: "fragor",
  warnings: 0,
  needsReview: false,
  attachments: 0,
  documents: 0,
};
const kind = (text: string, over: Partial<ReplySafetyInput> = {}) =>
  verifiedReplyKind({ ...base, text: `${text}\n\n${SIG}`, ...over });

describe("verified clarification questions", () => {
  it.each([
    "Hej Anna! Tack för din förfrågan. Hur gammal är elcentralen?",
    "Hej! Vilket rum gäller det? Kan ni skicka en bild på elcentralen?",
    "Hej,\nFör att förstå jobbet behöver vi veta lite mer. Är det en villa eller en lägenhet?",
    "Hur många uttag rör det sig om?",
    "Hej Anna!\n\nTack för bilderna. Har ni jordfelsbrytare?",
  ])("%s", (text) => expect(kind(text)).toBe("fraga"));

  it("is the same on WhatsApp, e-mail and SMS: the check takes no channel", () => {
    expect(verifiedReplyKind.length).toBe(1);
  });

  it("needs the interpretation to ask for follow-up questions", () => {
    const text = "Hej! Hur gammal är elcentralen?";
    expect(kind(text, { followUpQuestions: 0, recommendedAction: "platsbesok" })).toBeNull();
    expect(kind(text, { followUpQuestions: 0, recommendedAction: "fragor" })).toBe("fraga");
    expect(kind(text, { followUpQuestions: 1, recommendedAction: null })).toBe("fraga");
  });
});

describe("verified acknowledgements", () => {
  const told = { latestCustomer: "Här kommer bilderna på elcentralen.", followUpQuestions: 0 };
  it.each([
    "Hej Anna! Tack för bilderna.",
    "Tack så mycket för ditt meddelande.",
    "Hej! Vi har tagit emot dina bilder. Tack!",
    "Tack, det är noterat.",
  ])("%s", (text) => expect(kind(text, told)).toBe("kvittens"));

  it("is not enough when the customer asked or requested something", () => {
    for (const latestCustomer of [
      "Får jag dra kabeln själv?",
      "Kan ni komma på tisdag",
      "Jag vill avboka",
      "Vad kostar det",
    ])
      expect(kind("Tack för ditt meddelande.", { ...told, latestCustomer }), latestCustomer).toBeNull();
  });
});

describe("everything else waits for a person", () => {
  it.each([
    // technical advice, also when phrased as a question
    ["advice", "Hej! Ni kan dra kabeln själva fram till centralen. Hur lång är sträckan?"],
    ["advice as question", "Har ni tänkt på att ni får byta uttaget själva?"],
    ["advice as question", "Vet ni att det krävs behörighet för det arbetet?"],
    ["advice", "Det går bra att använda den gamla kabeln. Vilket rum gäller det?"],
    ["advice", "Vi rekommenderar en ny central. Hur gammal är den nuvarande?"],
    ["safety claim", "Det är ofarligt. Vilket rum gäller det?"],
    ["claim", "Vi har försäkring. Vilket rum gäller det?"],
    // commitments and times
    ["commitment", "Vi kan komma på tisdag. Vilket rum gäller det?"],
    ["commitment as question", "Passar det att vi kommer på tisdag?"],
    ["commitment as question", "Vill ni att vi bokar in ett platsbesök?"],
    ["commitment", "Tack för bilderna. Vi återkommer."],
    ["commitment", "Tack, då ses vi."],
    ["time", "Vilken tid passar er?"],
    // prices
    ["price", "Det kostar ca 5 000-6 000 kr. Vilket rum gäller det?"],
    ["price", "Hur stort är rummet? Priset är 4 500 kr."],
    ["price word", "Vill ni ha ett fast pris?"],
    ["price word", "Tack för din förfrågan. Offerten kommer snart."],
    ["number", "Är det 3 uttag det gäller?"],
    // structure
    ["free statement", "Hej! Det låter som ett trevligt projekt. Vilket rum gäller det?"],
    ["agreement", "Det låter bra."],
    ["unknown question form", "Stämmer det att huset är från sextiotalet?"],
    ["link", "Kan ni skicka en bild via www.exempel.se?"],
    ["too many questions", "Vilket rum gäller det? Hur gammal är centralen? Är det en villa?"],
    ["empty", ""],
  ])("%s: %s", (_why, text) => {
    expect(kind(text)).toBeNull();
    expect(kind(text, { latestCustomer: "Här är bilderna.", followUpQuestions: 0 })).toBeNull();
  });

  it("a long reply is not a simple question", () => {
    const long = Array.from({ length: 31 }, () => "Vilket rum").join(" ") + " gäller det?";
    expect(kind(long)).toBeNull();
  });

  it("a flagged draft, a warning, an attachment or a document is never verified", () => {
    const text = "Hej! Hur gammal är elcentralen?";
    expect(kind(text)).toBe("fraga");
    expect(kind(text, { needsReview: true })).toBeNull();
    expect(kind(text, { warnings: 1 })).toBeNull();
    expect(kind(text, { attachments: 1 })).toBeNull();
    expect(kind(text, { documents: 1 })).toBeNull();
  });

  it("does not let the signature hide text placed after it", () => {
    expect(
      verifiedReplyKind({ ...base, text: `Hur gammal är elcentralen?\n\n${SIG}\n\nVi kommer på tisdag kl 8.\n\n\n\nMvh` }),
    ).toBeNull();
    expect(
      verifiedReplyKind({ ...base, text: `Hur gammal är elcentralen?\n${SIG}\nNi kan göra det själva.` }),
    ).toBeNull();
  });
});
