import { describe, expect, it } from "vitest";
import {
  applyAnswers, craftsmanNotices, isCraftsmanNotice, markAsked, mergeQuestions, questionListBlock, questionsDone, readQuestionList, reminderProblems,
  repeatedQuestionProblems, replyPlan, updateQuestionList, withoutCraftsmanNotices, type ListMessage,
} from "../../supabase/functions/_shared/question-list";
import { sameQuestion, whatsappContentProblems, whatsappNeedsReview } from "../../supabase/functions/_shared/whatsapp-reply-policy";
import { canSendDraft } from "@/lib/can-send-draft";

const t = (n: number) => `2026-12-14T10:${String(n).padStart(2, "0")}:00Z`;
const UTTAG = "Hur många uttag gäller det?";
const KABEL = "Behöver det dras ny kabel?";

describe("the list's building blocks", () => {
  it("adds new questions once and keeps their ids", () => {
    const list = mergeQuestions(mergeQuestions({ items: [] }, [UTTAG, KABEL]), ["Hur många uttag gäller det?", "Vilken färg ska det vara?"]);
    expect(list.items.map(q => [q.id, q.text, q.status])).toEqual([
      ["q1", UTTAG, "oppen"], ["q2", KABEL, "oppen"], ["q3", "Vilken färg ska det vara?", "oppen"],
    ]);
  });

  it("counts asks from the company's own messages", () => {
    const msgs: ListMessage[] = [
      { from: "kund", text: "Jag vill byta uttag", time: t(1) },
      { from: "ai", text: "Tack! Hur många uttag gäller det?", time: t(2) },
    ];
    const [q] = markAsked(mergeQuestions({ items: [] }, [UTTAG]), msgs).items;
    expect(q).toMatchObject({ status: "stalld", asked: 1, asked_at: t(2) });
  });

  it("reads a stored list defensively", () => {
    expect(readQuestionList({ items: [{ id: "q1", text: UTTAG, status: "hacked", asked: -3 }, { text: 5 }, null] }).items)
      .toEqual([{ id: "q1", text: UTTAG, status: "oppen", asked: 0, asked_at: null, evidence: null, likely: false }]);
    expect(readQuestionList("nonsense")).toEqual({ items: [] });
    // An estimate is a stored status of its own and is kept as such.
    expect(readQuestionList({ items: [{ id: "q1", text: UTTAG, status: "uppskattat", evidence: "kanske 5 eller 6" }] }).items[0])
      .toMatchObject({ status: "uppskattat", evidence: "kanske 5 eller 6", likely: false });
  });

  it("the shared similarity rule keeps WhatsApp's repeat check unchanged", () => {
    expect(sameQuestion("Hur många uttag gäller det?", "Hur många uttag gäller det")).toBe(true);
    expect(sameQuestion("Hur många uttag gäller det?", "Behöver det dras ny kabel?")).toBe(false);
    const msgs = [{ from: "ai", text: "Hur många uttag gäller det?" }, { from: "kund", text: "Hmm" }];
    expect(whatsappContentProblems("Hur många uttag gäller det?", msgs, null)).toEqual(["Samtalsregel: upprepa inte en fråga som firman redan ställt; låt den ligga"]);
  });
});

describe("answers need the customer's own words", () => {
  const msgs: ListMessage[] = [
    { from: "kund", text: "Jag vill byta uttag", time: t(1) },
    { from: "ai", text: "Hur många uttag gäller det?", time: t(2) },
    { from: "kund", text: "Det är fyra stycken i köket.", time: t(3) },
  ];
  const asked = () => markAsked(mergeQuestions({ items: [] }, [UTTAG]), msgs);

  it("accepts an answer whose quote is in a customer message after the question", () => {
    const [q] = applyAnswers(asked(), [{ question_id: "q1", status: "besvarad", evidence: "fyra stycken" }], msgs).items;
    expect(q).toMatchObject({ status: "besvarad", evidence: "fyra stycken" });
  });

  it("ignores an invented quote, a quote from before the question and an unknown status", () => {
    const early = [{ from: "kund", text: "fyra stycken kanske", time: t(0) }, ...msgs.slice(0, 2)];
    for (const [answer, conversation] of [
      [{ question_id: "q1", status: "besvarad", evidence: "sex stycken" }, msgs],
      [{ question_id: "q1", status: "besvarad", evidence: "fyra stycken" }, early],
      [{ question_id: "q1", status: "klar", evidence: "fyra stycken" }, msgs],
    ] as const) {
      const list = markAsked(mergeQuestions({ items: [] }, [UTTAG]), conversation);
      expect(applyAnswers(list, [answer as never], conversation).items[0]!.status).toBe("stalld");
    }
  });

  it("a likely answer stays open and is confirmed in the next reply", () => {
    const more = [...msgs.slice(0, 2), { from: "kund", text: "Några stycken i köket, kanske fyra", time: t(3) }];
    const list = applyAnswers(markAsked(mergeQuestions({ items: [] }, [UTTAG]), more), [{ question_id: "q1", status: "trolig", evidence: "kanske fyra" }], more);
    expect(list.items[0]).toMatchObject({ status: "stalld", likely: true });
    expect(questionListBlock(list, more)).toContain('Jag tolkar det som att kanske fyra, stämmer det?');
  });

  it("an estimate closes the question, is never asked again and is told to the craftsman", () => {
    const more = [...msgs.slice(0, 2), { from: "kund", text: "Vet inte hur många uttag det är, kanske 5 eller 6.", time: t(3) }];
    const list = applyAnswers(markAsked(mergeQuestions({ items: [] }, [UTTAG]), more), [{ question_id: "q1", status: "uppskattning", evidence: "kanske 5 eller 6" }], more);
    expect(list.items[0]).toMatchObject({ status: "uppskattat", evidence: "kanske 5 eller 6", likely: false });
    expect(replyPlan(list, more).closed.map(q => q.id)).toEqual(["q1"]);
    expect(replyPlan(list, more).remind).toEqual([]);
    expect(questionsDone(list)).toBe(true);
    expect(repeatedQuestionProblems(UTTAG, list, more)).toHaveLength(1);
    expect(craftsmanNotices(list)).toEqual([`Kunden har angett en uppskattning: ${UTTAG} ("kanske 5 eller 6")`]);
    // The reply may say what the price builds on, but must not ask again.
    const block = questionListBlock(list, more);
    expect(block).toContain('kunden har angett en uppskattning: "kanske 5 eller 6"');
    expect(block).toContain("Vi räknar med 6 vägguttag");
    expect(block).not.toContain("FRÅGA NU");
  });

  it("an estimate without a digit in the quote is only a likely answer", () => {
    const more = [...msgs.slice(0, 2), { from: "kund", text: "Ungefär hälften av dem vill jag byta.", time: t(3) }];
    const list = applyAnswers(markAsked(mergeQuestions({ items: [] }, [UTTAG]), more), [{ question_id: "q1", status: "uppskattning", evidence: "ungefär hälften" }], more);
    expect(list.items[0]).toMatchObject({ status: "stalld", likely: true, evidence: "ungefär hälften" });
  });
});

describe("asking, reminding and telling the craftsman", () => {
  it("asks at most three new questions, then waits while the customer has not written", () => {
    const msgs: ListMessage[] = [{ from: "kund", text: "Hej, jag vill ha nya uttag och lampor", time: t(1) }];
    const FARG = "Vilken färg ska det vara?";
    const list = updateQuestionList(null, [UTTAG, KABEL, FARG, "Var sitter uttagen?"], [], msgs);
    expect(replyPlan(list, msgs).ask.map(q => q.text)).toEqual([UTTAG, KABEL, FARG]);
    const after = [...msgs, { from: "ai", text: `${UTTAG} ${KABEL} ${FARG}`, time: t(2) }];
    const plan = replyPlan(updateQuestionList(list, [], [], after), after);
    expect(plan.waiting.map(q => q.text)).toEqual([UTTAG, KABEL, FARG]);
    expect(plan.remind).toEqual([]);
  });

  it("reminds once when the customer wrote without answering, then hands it to the craftsman", () => {
    const base: ListMessage[] = [
      { from: "kund", text: "Jag vill byta uttag", time: t(1) },
      { from: "ai", text: UTTAG, time: t(2) },
      { from: "kund", text: "När kan ni komma?", time: t(3) },
    ];
    let list = updateQuestionList(null, [UTTAG], [], base);
    expect(replyPlan(list, base).remind.map(q => q.id)).toEqual(["q1"]);
    expect(questionListBlock(list, base)).toContain("Jag kan ha missat att det besvarats, men hur var det med …?");

    const reminded = [...base, { from: "ai", text: "Jag kan ha missat att det besvarats, men hur många uttag gäller det?", time: t(4) },
      { from: "kund", text: "Tack!", time: t(5) }];
    list = updateQuestionList(list, [], [], reminded);
    expect(list.items[0]).toMatchObject({ status: "obesvarad", asked: 2 });
    expect(craftsmanNotices(list)).toEqual([`Kunden har inte svarat på: ${UTTAG} (frågat 2 gånger)`]);
    expect(replyPlan(list, reminded).remind).toEqual([]);
    expect(questionsDone(list)).toBe(true);
  });

  it("a question the customer met with a likely answer becomes an estimate after two asks, never \"not answered\"", () => {
    const base: ListMessage[] = [
      { from: "kund", text: "Jag vill byta uttag", time: t(1) },
      { from: "ai", text: UTTAG, time: t(2) },
      { from: "kund", text: "När kan ni komma?", time: t(3) },
    ];
    const opened = updateQuestionList(null, [UTTAG], [], base);
    const answered: ListMessage[] = [...base, { from: "ai", text: "Jag kan ha missat att det besvarats, men hur många uttag gäller det?", time: t(4) },
      { from: "kund", text: "Vet inte riktigt, kanske 5 eller 6.", time: t(5) }];
    // The model may still call it only likely: the customer's estimate is kept either way.
    for (const status of ["trolig", "uppskattning"] as const) {
      const list = updateQuestionList(opened, [], [{ question_id: "q1", status, evidence: "kanske 5 eller 6" }], answered);
      expect(list.items[0]).toMatchObject({ status: "uppskattat", asked: 2, evidence: "kanske 5 eller 6", likely: false });
      expect(craftsmanNotices(list)).toEqual([`Kunden har angett en uppskattning: ${UTTAG} ("kanske 5 eller 6")`]);
      expect(questionsDone(list)).toBe(true);
      expect(replyPlan(list, answered).remind).toEqual([]);
    }
  });

  it("\"does not know\" is never asked again and is shown to the craftsman", () => {
    const msgs: ListMessage[] = [
      { from: "kund", text: "Jag vill ha ny belysning", time: t(1) },
      { from: "ai", text: KABEL, time: t(2) },
      { from: "kund", text: "Ingen aning tyvärr, vet inte hur det ser ut.", time: t(3) },
    ];
    const list = updateQuestionList(null, [KABEL], [{ question_id: "q1", status: "vet_inte", evidence: "vet inte hur det ser ut" }], msgs);
    expect(list.items[0]!.status).toBe("vet_inte");
    expect(craftsmanNotices(list)).toEqual([`Kunden vet inte: ${KABEL}`]);
    expect(repeatedQuestionProblems("Behöver det dras ny kabel?", list, msgs)).toHaveLength(1);
    expect(questionListBlock(list, msgs)).toContain("Ställ inga prisavgörande följdfrågor i det här svaret.");
  });

  it("an answered question is not asked again and new questions from the answers are added", () => {
    const msgs: ListMessage[] = [
      { from: "kund", text: "Jag vill byta uttag", time: t(1) },
      { from: "ai", text: UTTAG, time: t(2) },
      { from: "kund", text: "Fyra uttag, och de sitter i badrummet.", time: t(3) },
    ];
    const list = updateQuestionList(null, [UTTAG], [], msgs);
    const next = updateQuestionList(list, ["Ska de vara jordade för badrum?"], [{ question_id: "q1", status: "besvarad", evidence: "Fyra uttag" }], msgs);
    expect(next.items.map(q => [q.text, q.status])).toEqual([[UTTAG, "besvarad"], ["Ska de vara jordade för badrum?", "oppen"]]);
    expect(questionsDone(next)).toBe(false);
  });

  it("stops wording that makes the customer feel told off", () => {
    expect(reminderProblems("Du har inte svarat på hur många uttag det är.")).toHaveLength(1);
    expect(reminderProblems("Som jag frågade tidigare: hur många uttag?")).toHaveLength(1);
    expect(reminderProblems("Jag kan ha missat att det besvarats, men hur många uttag gäller det?")).toEqual([]);
  });

  it("filters out informational craftsman notices without hiding real review warnings", () => {
    const notices = craftsmanNotices({
      items: [
        { id: "q1", text: UTTAG, status: "obesvarad", asked: 2, asked_at: t(4), evidence: null, likely: false },
        { id: "q2", text: "Har ni något dokument eller ritning?", status: "vet_inte", asked: 1, asked_at: t(2), evidence: "vet inte", likely: false },
        { id: "q3", text: "Hur många vägguttag?", status: "uppskattat", asked: 2, asked_at: t(4), evidence: "kanske 5 eller 6", likely: false },
      ],
    });
    expect(notices).toEqual([
      `Kunden har inte svarat på: ${UTTAG} (frågat 2 gånger)`,
      "Kunden vet inte: Har ni något dokument eller ritning?",
      'Kunden har angett en uppskattning: Hur många vägguttag? ("kanske 5 eller 6")',
    ]);
    for (const notice of notices) expect(isCraftsmanNotice(notice)).toBe(true);
    expect(withoutCraftsmanNotices(notices)).toEqual([]);
    expect(whatsappNeedsReview(withoutCraftsmanNotices(notices))).toBe(false);

    // Real rule violations (including question-list reply rules) are never treated as notices.
    const realWarnings = [
      ...reminderProblems("Du har inte svarat på frågan."),
      "Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments",
      "Materialregel: säg inte att material ingår utan exakt produkt angiven av kunden",
      "Belopp som inte finns i kalkylen: 9999 kr",
      "Dokumentregel: lova inga dokument som inte väljs för utskick",
      "Underlag saknas: Dimmer är inte prissatt eftersom kunden inte har bett om det. Kontrollera innan svaret skickas.",
    ];
    for (const warning of realWarnings) expect(isCraftsmanNotice(warning)).toBe(false);
    expect(withoutCraftsmanNotices([...notices, ...realWarnings])).toEqual(realWarnings);
    expect(whatsappNeedsReview(withoutCraftsmanNotices([...notices, realWarnings[1]!]))).toBe(true);

    // A draft with only notices has needs_review=false and can be approved without editing; a real warning blocks until edited.
    const thread = { pendingSender: null, waWin: true };
    const noticeOnlyDraft = { text: "Hej, här är svaret.", v: "std" as const, ch: "email" as const, att: [], edited: false, warn: notices, review: false };
    expect(canSendDraft(thread, noticeOnlyDraft, true)).toMatchObject({ ok: true, reason: undefined });
    const blockedDraft = { ...noticeOnlyDraft, warn: [...notices, realWarnings[1]!], review: true };
    expect(canSendDraft(thread, blockedDraft, true).ok).toBe(false);
    expect(canSendDraft(thread, { ...blockedDraft, edited: true }, true).ok).toBe(true);
  });
});

describe("wiring helpers and the flag", () => {
  it("adds the answers field to a tool without changing anything else", async () => {
    const { withQuestionAnswers, QUESTION_ANSWERS_FIELD } = await import("../../supabase/functions/_shared/question-list");
    const tool = { name: "x", input_schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } };
    const wrapped = withQuestionAnswers(tool);
    expect(Object.keys(wrapped.input_schema.properties as object)).toEqual(["a", QUESTION_ANSWERS_FIELD]);
    expect(wrapped.input_schema.required).toEqual(["a"]);
    expect(tool.input_schema.properties).toEqual({ a: { type: "string" } });
    // The model may call an answer an estimate; the field is otherwise as before.
    const answers = (wrapped.input_schema.properties as unknown as Record<string, { items: { properties: { status: { enum: string[] } } } }>)[QUESTION_ANSWERS_FIELD]!;
    expect(answers.items.properties.status.enum).toEqual(["besvarad", "vet_inte", "trolig", "uppskattning"]);
  });

  it("parses answers defensively and shows only unanswered questions to the model", async () => {
    const { parseQuestionAnswers, questionListPrompt } = await import("../../supabase/functions/_shared/question-list");
    expect(parseQuestionAnswers([{ question_id: "q1", status: "besvarad", evidence: "fyra" }, { question_id: "q2", status: "klar", evidence: "x" }, "nej"]))
      .toEqual([{ question_id: "q1", status: "besvarad", evidence: "fyra" }]);
    expect(parseQuestionAnswers([{ question_id: "q1", status: "uppskattning", evidence: "kanske 5 eller 6" }]))
      .toEqual([{ question_id: "q1", status: "uppskattning", evidence: "kanske 5 eller 6" }]);
    expect(parseQuestionAnswers(null)).toEqual([]);
    const prompt = questionListPrompt({ items: [
      { id: "q1", text: UTTAG, status: "besvarad", asked: 1, asked_at: t(1), evidence: "fyra", likely: false },
      { id: "q2", text: KABEL, status: "stalld", asked: 1, asked_at: t(1), evidence: null, likely: false },
    ] });
    expect(prompt).toContain(`- q2 | ${KABEL}`);
    expect(prompt).not.toContain(UTTAG);
    expect(prompt).toContain('"uppskattning" när kunden anger en uppskattning');
  });

  it("QUESTIONS_FIRST asks until the list is done, with a last stop, and keeps today's rule without the list", async () => {
    const { questionsFirst, QUESTION_SAFETY_ROUNDS, QUESTION_ROUNDS } = await import("../../supabase/functions/_shared/questions-first");
    const replies = (n: number) => [{ from: "kund", text: "Hej" }, ...Array.from({ length: n }, () => ({ from: "ai", text: "Fråga?" }))];
    expect(questionsFirst({ on: true, followUps: 0, messages: replies(3), listDone: false })).toBe(true);
    expect(questionsFirst({ on: true, followUps: 2, messages: replies(1), listDone: true })).toBe(false);
    expect(questionsFirst({ on: true, followUps: 2, messages: replies(QUESTION_SAFETY_ROUNDS), listDone: false })).toBe(false);
    expect(questionsFirst({ on: true, followUps: 2, messages: replies(QUESTION_ROUNDS) })).toBe(false);
    expect(questionsFirst({ on: false, followUps: 2, messages: replies(0), listDone: false })).toBe(false);
  });

  it("is registered with both channel parts, and the Edge functions read it per channel", async () => {
    const { FEATURE_FLAGS } = await import("../../supabase/functions/_shared/feature-flag");
    expect(FEATURE_FLAGS.QUESTION_LIST.parts).toEqual(["email", "whatsapp"]);
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    for (const fn of ["interpret-request", "write-reply"]) {
      const src = readFileSync(resolve(__dirname, `../../supabase/functions/${fn}/index.ts`), "utf8");
      expect(src).toContain('featureChannelsForCompany(flagEnv, db, companyId, "QUESTION_LIST")');
    }
    const interpret = readFileSync(resolve(__dirname, "../../supabase/functions/interpret-request/index.ts"), "utf8");
    expect(interpret).toContain("listOn ? withQuestionAnswers(t) : t");
  });
});

describe("no count of the questions, and at most three per round", () => {
  it("rewrites a reply that says how many things it asks, and accepts the neutral lead-in", async () => {
    const { countedQuestionsProblems } = await import("../../supabase/functions/_shared/question-list");
    for (const bad of [
      "För att kunna räkna på det här behöver vi veta två saker:",
      "Vi har ett par frågor först.",
      "Jag har några följdfrågor om jobbet.",
      "Då behöver vi svar på 3 frågor.",
      "Vi behöver två prisavgörande frågor.",
    ]) expect(countedQuestionsProblems(bad), bad).toHaveLength(1);
    for (const ok of [
      "För att kunna räkna på det här behöver vi veta lite mer:",
      "Har du en fråga till oss? Hur många uttag gäller det?",
      "Hur många saker ska monteras?",
    ]) expect(countedQuestionsProblems(ok), ok).toEqual([]);
  });

  it("the reply-safety lead-in accepts 'behöver vi veta lite mer'", async () => {
    const src = (await import("node:fs")).readFileSync("supabase/functions/_shared/reply-safety.ts", "utf8");
    expect(src).toContain("behöver (?:vi|jag) (?:veta|få veta) lite mer");
  });

  it("asks at most three new questions in a round, reminders included", () => {
    const four = mergeQuestions({ items: [] }, [UTTAG, KABEL, "Vilken färg ska det vara?", "Var sitter uttagen?"]);
    const plan = replyPlan(four, [{ from: "kund", text: "Jag vill byta uttag", time: t(1) }]);
    expect(plan.ask).toHaveLength(3);
    expect(plan.remind.length + plan.ask.length).toBeLessThanOrEqual(3);
    expect(questionListBlock(four, [{ from: "kund", text: "Jag vill byta uttag", time: t(1) }])).toContain("Högst 3 frågor totalt");
  });

  it("the list block and the price line share the no-count rule", async () => {
    const { NO_QUESTION_COUNT_RULE, QUESTIONS_FIRST_PRICE_LINE } = await import("../../supabase/functions/_shared/questions-first");
    const list = mergeQuestions({ items: [] }, [UTTAG]);
    expect(questionListBlock(list, [{ from: "kund", text: "Hej", time: t(1) }])).toContain(NO_QUESTION_COUNT_RULE);
    expect(QUESTIONS_FIRST_PRICE_LINE).toContain(NO_QUESTION_COUNT_RULE);
  });
});
