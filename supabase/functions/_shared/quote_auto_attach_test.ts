// Run with:  deno test supabase/functions/_shared/quote_auto_attach_test.ts
// The rule behind QUOTE_AUTO_ATTACH: the quote is attached to the AI draft only when the reply must contain a price.
function assertEquals(a: unknown, b: unknown, msg = "") { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg} expected ${y} but got ${x}`); }
import { calc, type Quote } from "./calc.ts";
import { estimateRange, priceNeeded } from "./reply-policy.ts";
import { isQuoteAutoAttachEnabled, quoteAttachmentLabel, shouldAttachQuote, withQuoteAttachment, rereadQuoteAttachments } from "./quote-auto-attach.ts";

const quote: Quote = {
  nr: "1007", prisform: "uppskattning",
  lines: [
    { t: "Byte av vägguttag", typ: "arbete", q: 6, u: "st", p: 450, rot: true },
    { t: "Vägguttag jordat", typ: "material", q: 6, u: "st", p: 120, rot: false },
  ],
};
const kr = (n: number) => Math.round(n).toLocaleString("sv-SE").replace(/[\u00a0\u202f]/g, " ");
type Msg = { from: string; text: string };

// The same decision write-reply makes: needsPrice, then the attachments it saves (null = the column is not written).
function saved(flag: string | undefined, messages: Msg[], q: Quote | null, existing: unknown): string[] | null {
  const needsPrice = priceNeeded(messages, q);
  return shouldAttachQuote(isQuoteAutoAttachEnabled(flag), needsPrice, q) ? withQuoteAttachment(existing, q) : null;
}

const first: Msg[] = [{ from: "kund", text: "Hej, jag vill byta sex vägguttag i vardagsrummet." }];
const priceSent = (q: Quote): Msg => {
  const { low, high } = estimateRange(q);
  return { from: "ai", text: `Det landar på ca ${kr(low.inkl)}–${kr(high.inkl)} kr inkl. moms.` };
};

Deno.test("the flag is on only for true or 1", () => {
  assertEquals(["true", "1", " TRUE "].map(isQuoteAutoAttachEnabled), [true, true, true]);
  assertEquals([undefined, null, "", "0", "false", "yes"].map(isQuoteAutoAttachEnabled), [false, false, false, false, false, false]);
});

Deno.test("the first price attaches the quote, with the label Bifoga uses", () => {
  assertEquals(quoteAttachmentLabel(quote.nr), "Offert #1007");
  assertEquals(saved("true", first, quote, []), ["Offert #1007"]);
  assertEquals(saved("1", first, quote, null), ["Offert #1007"]);
});

Deno.test("a changed price attaches the quote again", () => {
  const changed: Quote = { ...quote, lines: quote.lines.map((l) => ({ ...l, q: 10 })) };
  const messages = [...first, priceSent(quote), { from: "kund", text: "Gör det tio uttag istället." }];
  assertEquals(saved("true", messages, changed, []), ["Offert #1007"]);
});

Deno.test("a reply that only asks questions attaches nothing", () => {
  // No quote yet: the AI can only ask.
  assertEquals(saved("true", first, null, ["Villkor.pdf"]), null);
  // A quote without a priced line gives no price either.
  assertEquals(calc({ ...quote, lines: [] }).inkl, 0);
  assertEquals(saved("true", first, { ...quote, lines: [] }, []), null);
  // The customer only acknowledges.
  assertEquals(saved("true", [{ from: "kund", text: "Tack!" }], quote, []), null);
});

Deno.test("an unchanged price that was already sent attaches nothing", () => {
  const messages = [...first, priceSent(quote), { from: "kund", text: "Uttagen sitter i vardagsrummet på bottenvåningen." }];
  assertEquals(priceNeeded(messages, quote), false);
  assertEquals(saved("true", messages, quote, []), null);
  assertEquals(saved("true", messages, quote, ["Villkor.pdf"]), null);
});

Deno.test("attachments already on the draft are kept, in order", () => {
  assertEquals(saved("true", first, quote, ["Villkor.pdf", "Försäkringsbevis"]), ["Villkor.pdf", "Försäkringsbevis", "Offert #1007"]);
  // An older quote a person attached stays; entries that are not text are not carried over.
  assertEquals(saved("true", first, quote, ["Offert #1006", 7, null]), ["Offert #1006", "Offert #1007"]);
});

Deno.test("the same quote is never added twice", () => {
  assertEquals(saved("true", first, quote, ["Offert #1007"]), ["Offert #1007"]);
  assertEquals(saved("true", first, quote, ["Offert #1007", "Villkor.pdf"]), ["Offert #1007", "Villkor.pdf"]);
  assertEquals(withQuoteAttachment(withQuoteAttachment(["Villkor.pdf"], quote), quote), ["Villkor.pdf", "Offert #1007"]);
});

Deno.test("flag off changes nothing", () => {
  for (const flag of [undefined, "", "0", "false"]) {
    assertEquals(saved(flag, first, quote, []), null);
    assertEquals(saved(flag, first, quote, ["Villkor.pdf"]), null);
  }
});

Deno.test("a failed attachment re-read saves the AI reply without changing personal attachments or logging personal data", async () => {
  for (const transportFailure of [false, true]) {
    const stages: string[] = [];
    const existing = { text: "Previous draft", attachments: ["Villkor.pdf", "Offert #1006"] };
    const attachments = await rereadQuoteAttachments(async () => {
      const error = new Error("Synthetic private customer information");
      if (transportFailure) throw error;
      return { data: null, error };
    }, quote, (stage) => stages.push(stage));
    const update = { text: "The newly generated AI reply", ...(attachments ? { attachments } : {}) };
    // The update omits the column entirely: even attachments added during generation stay in the database.
    const persisted = { ...existing, ...update };
    assertEquals(attachments, null);
    assertEquals(Object.hasOwn(update, "attachments"), false);
    assertEquals(persisted.text, "The newly generated AI reply");
    assertEquals(persisted.attachments, ["Villkor.pdf", "Offert #1006"]);
    assertEquals(stages, ["draft_attachments_reread_failed"]);
  }
});

Deno.test("a successful re-read still appends the quote to the current attachments", async () => {
  const stages: string[] = [];
  const attachments = await rereadQuoteAttachments(
    async () => ({ data: { attachments: ["Villkor.pdf"] }, error: null }),
    quote, (stage) => stages.push(stage),
  );
  assertEquals(attachments, ["Villkor.pdf", "Offert #1007"]);
  assertEquals(stages, []);
});
