// POST /interpret-request
// Step 1 of the core flow: the AI interprets the inquiry thread.
// It picks moments ONLY from the company's catalog. Code then validates the
// moment ids and sets the confidence level by fixed rules.
//
// Body: { thread_id, price_choice? }. price_choice ({ name, use: "hand" | "list" }, or a list of them) is a signed-in
// person's choice between their own price and the price list's (QUOTE_KEEP_EDITS); never read in job mode. Company, catalog, customer and messages are loaded
// from the database for the logged-in user's company (RLS applies).
// Saves asks, facts, why and the interpretation on the thread, then builds
// the quote in code whenever at least one item matches the catalog.
// Returns the interpretation plus validation warnings.

import { handleOptions, json } from "../_shared/cors.ts";
import { AiError, callClaudeTool, type ContentBlock } from "../_shared/anthropic.ts";
import { logAiCall } from "../_shared/log.ts";
import { requireCompany, type AuthContext } from "../_shared/auth.ts";
import { buildQuoteLines } from "../_shared/build-quote.ts";
import { INTERPRET_SYSTEM, INTERPRET_TOOL, INTERPRET_VERSION, WHATSAPP_INTERPRET_RULES, whatsappInterpretTool } from "../_shared/prompts.ts";
import { scopeToActiveJob, stabiliseMoments, addressUpdate, type JobItem, type AddressClaim } from "../_shared/whatsapp-job.ts";
import { jobRulesOn, jobRulesText } from "../_shared/job-scope.ts";
import { normaliseInterpretation } from "../_shared/interpretation-shape.ts";
import { startMessageJob } from '../_shared/message-job.ts';
import { loadConversation, formatConversation, type ConversationMessage } from '../_shared/conversation.ts';
import { matchCatalogByName, priceGapOn } from '../_shared/price-gap.ts';
import { channelOn, featureChannelsForCompany, featurePartsForCompany } from '../_shared/feature-flag.ts';
import { declineFact, declinedState, mergeDecline, parseDecline, withoutDeclined } from '../_shared/price-decline.ts';
import { JOB_ASK_FIELD, JOB_NO_FIELD, jobBankFact, readJobBank, splitByBank } from '../_shared/job-bank.ts';
import { missingPriceItems } from '../_shared/price-gap.ts';
import { SIGNATURE_NAME_FIELD, SIGNATURE_NAME_RULE, signatureName, signatureNameFact, withSignatureName } from '../_shared/signature-name.ts';
import { QUESTION_ANSWERS_FIELD, parseQuestionAnswers, questionListPrompt, readQuestionList, updateQuestionList, withQuestionAnswers } from '../_shared/question-list.ts';
import { REPLY_NEEDED_RULE, replyNeededAnswer, withReplyNeededIf } from '../_shared/thanks-only.ts';
import { aiQuoteLines, mergeQuoteLines, parsePriceChoice, priceChoices, priceConflicts, priceKept, quoteKeepEditsOn, WON_QUOTE_FACT,
  type MergeLine, type PriceConflict } from '../_shared/quote-merge.ts';
import { caseItems, caseMessageParts, readCaseLinks, sharedReplies, type CaseViewMessage } from '../_shared/case-view.ts';
import { BORROWED_CHECK_FIELD, borrowedFactLine, borrowedFactsValue, buildCaseBackground, caseBackgroundBlock, confirmedFactLines,
  evaluateBackground, evidenceSource, MAX_BACKGROUND_CASES, parseBorrowedCheck, readBorrowedFacts, readPlaceDecisions, withBorrowedCheck,
  withoutBorrowedEvidence, type BackgroundFact, type CaseBackgroundInput, type PriorCase } from '../_shared/case-background.ts';

interface Interpretation {
  job_title: string; place: string | null;
  items: { moment_id: string | null; moment_name: string; quantity: number; unit: string; note: string | null }[];
  assumptions: string[]; unclear: string[];
  risks: { type: string; text: string }[];
  customer_questions: { question: string; answerable_now: boolean }[];
  follow_up_questions: string[];
  facts: { kind: string; text: string }[];
  recommended_action: "offert" | "fragor" | "platsbesok";
  confidence: "hög" | "medel" | "låg";
  why: string;
}

const HIGH_RISK = ["barande", "fukt_vatrum", "asbest", "el_behorighet", "bygglov"];

Deno.serve(async (req) => {
  const pre = handleOptions(req); if (pre) return pre;
  const started = await startMessageJob(req); if (started) return started;
  const auth = await requireCompany(req); if (auth instanceof Response) return auth;
  const { db, companyId } = auth;
  const input = await req.json().catch(() => null);
  const threadId = typeof input?.thread_id === "string" ? input.thread_id : "";
  const thread = await db.from("threads").select("id,customer_id,place,channel,interpretation").eq("id", threadId).eq("company_id", companyId).maybeSingle();
  if (!thread.data) return json({ error: "Tråden finns inte" }, 404);
  const [company, moments, customer, msgs] = await Promise.all([
    db.from("companies").select("hourly_rate_ex_vat,travel_fee").eq("id", companyId).single(),
    db.from("moments").select("id,name,unit,role,hours_per_unit,material_per_unit_ex_vat,rot_eligible").eq("company_id", companyId).eq("active", true),
    db.from("customers").select("name,place,address").eq("id", thread.data.customer_id).maybeSingle(),
    loadConversation(db, threadId, companyId).then(data => ({ data, error: null })).catch(() => ({ data: null, error: true })),
  ]);
  if (company.error || moments.error || msgs.error || !msgs.data?.length) return json({ error: "Kunde inte läsa tråden" }, 400);
  // QUOTE_KEEP_EDITS and PRICE_GAP_BOX (channel lists, empty by default): the live channels, plus those ticked on the
  // page "Tester" for this company (docs/feature-flags.md; no read while TEST_COMPANY is off). The status is read here
  // because the next line overwrites it.
  const flagEnv = (name: string) => Deno.env?.get?.(name);
  const [keepEditsChannels, priceGapList, signatureParts, declineList, jobScopeList, questionListChannels, caseChannels, thanksList] = await Promise.all([
    featureChannelsForCompany(flagEnv, db, companyId, "QUOTE_KEEP_EDITS"),
    featureChannelsForCompany(flagEnv, db, companyId, "PRICE_GAP_BOX"),
    featurePartsForCompany(flagEnv, db, companyId, "CUSTOMER_NAME_SIGNATURE"),
    featureChannelsForCompany(flagEnv, db, companyId, "PRICE_GAP_DECLINE"),
    featureChannelsForCompany(flagEnv, db, companyId, "JOB_SCOPE"),
    featureChannelsForCompany(flagEnv, db, companyId, "QUESTION_LIST"),
    featureChannelsForCompany(flagEnv, db, companyId, "CASES"),
    featureChannelsForCompany(flagEnv, db, companyId, "THANKS_NO_REPLY"),
  ]);
  // CASES (step 9): a follow-up stored in a won case (estim_case_receive keep_status) leaves it 'vunnen'.
  const casesOn = channelOn(caseChannels, thread.data.channel);
  const keepWon = casesOn;
  // CASES (#362 step 3, _shared/case-view.ts): the case sees its own messages minus other cases' words, plus the words
  // of messages linked to it, and background facts from the customer's other cases. Off: no extra read, nothing changes;
  // a missing case_message_links table is today's path.
  const caseView = casesOn ? await loadCaseView(db, companyId, threadId, msgs.data) : null;
  if (caseView === 'failed') return json({ error: "Kunde inte läsa tråden" }, 400);
  const borrowedAll = casesOn ? await loadBackground(db, companyId, threadId, thread.data.customer_id, customer.data) : [];
  // THANKS_NO_REPLY (test mode, per channel; _shared/thanks-only.ts): also ask whether the latest message needs a reply.
  // Off: no read while TEST_COMPANY is off, and the prompt and tool are unchanged.
  const thanksOn = priceGapOn(new Set(thanksList), thread.data.channel);
  // CUSTOMER_NAME_SIGNATURE (test mode, part email): ask for the name the customer signs with; code decides below.
  const signatureOn = thread.data.channel === "email" && signatureParts.includes("email");
  const keepEdits = quoteKeepEditsOn(new Set(keepEditsChannels), thread.data.channel);
  // QUESTION_LIST (test mode, per channel; _shared/question-list.ts): the saved list of price-deciding questions is shown
  // to the model, which says which ones the customer answered; code checks each answer's quote and keeps the list.
  const listOn = priceGapOn(new Set(questionListChannels), thread.data.channel);
  // A person's price choice is checked before anything is changed: only for an item this conversation holds a choice
  // for, only with the flag on for the channel, and never from a job (its body is not a person's).
  const previous = thread.data.interpretation;
  const choices = keepEdits ? priceChoices(previous) : {};
  if (input?.price_choice !== undefined) {
    const chosen = keepEdits && !auth.jobId
      ? parsePriceChoice(input.price_choice, [...priceConflicts(previous), ...priceKept(previous)].map(c => c.name)) : null;
    if (!chosen) return json({ error: "Prisvalet kunde inte användas" }, 400);
    Object.assign(choices, chosen);
  }
  // PRICE_GAP_DECLINE (test mode, per channel; _shared/price-decline.ts): work a person declined in the price box stays
  // out of the job, and a declined request gets no quote. The choice is a signed-in member's, never a job's.
  // JOB_BANK (test mode, per channel; _shared/job-bank.ts): a no in "Gör ni detta?" declines the item here the same way.
  const jobBankOn = channelOn(await featureChannelsForCompany(flagEnv, db, companyId, "JOB_BANK"), thread.data.channel);
  const declineOn = priceGapOn(new Set(declineList), thread.data.channel) || jobBankOn;
  let decline = declineOn ? declinedState(previous) : { items: [], all: false };
  if (input?.declined_items !== undefined || input?.decline_all !== undefined) {
    const chosen = declineOn && !auth.jobId ? parseDecline(input) : null;
    if (!chosen) return json({ error: "Valet kunde inte användas" }, 400);
    decline = mergeDecline(decline, chosen);
  }
  const statusBefore = keepEdits ? await db.from("threads").select("status").eq("id", threadId).eq("company_id", companyId).maybeSingle() : null;
  const analys = db.from("threads").update({ status: "analys" }).eq("id", threadId);
  await (keepWon ? analys.neq("status", "vunnen") : analys);
  const body = {
    company_id: companyId, request_id: threadId,
    catalog: moments.data.map((m) => ({ id: m.id, name: m.name, unit: m.unit, role: m.role })),
    customer: { name: customer.data?.name ?? "okänd", housing: customer.data?.place ?? thread.data.place ?? undefined },
    messages: (caseView?.messages ?? msgs.data).map((m) => ({ from: m.from, text: m.text, time: m.sent_at })),
  };

  const catalogText = body.catalog
    .map((m: { id: string; name: string; unit: string; role?: string }) => `${m.id} | ${m.name} | ${m.unit}${m.role ? " | " + m.role : ""}`)
    .join("\n");
  const threadText = formatConversation(body.messages);

  const content: ContentBlock[] = [];
  content.push({
    type: "text",
    text: `MOMENTKATALOG (id | namn | enhet | roll):\n${catalogText}\n\nKUND: ${body.customer?.name ?? "okänd"}${body.customer?.housing ? ", " + body.customer.housing : ""}\n\nHELA KONVERSATIONEN I TIDSORDNING:\n${threadText}\n\nBehåll tidigare bekräftade kunduppgifter om kunden inte korrigerat dem. Kundens senaste besked gäller vid ändringar. Ta aldrig med följdfrågor som kunden redan har besvarat någonstans i konversationen. Firmans antaganden är inte kundbekräftelser.`,
  });
  // CASES: facts from the customer's other cases (_shared/case-background.ts), by scope ('kund' always, 'plats' only at
  // the same place), age and this case's own words; never lines, quantities or amounts, never evidence or a field.
  const ownAddress = (v: unknown) => typeof v === 'string' ? v : (v && typeof v === 'object' ? (v as { value?: unknown }).value : null);
  const savedOwn = previous && typeof previous === 'object' ? previous as Record<string, unknown> : null;
  const backgroundInput: CaseBackgroundInput = {
    now: new Date().toISOString(),
    caseAddress: [ownAddress(savedOwn?.['job_address']), ownAddress(savedOwn?.['customer_address'])].find((v): v is string => typeof v === 'string' && v.trim() !== '') ?? null,
    customerTexts: body.messages.filter((m) => m.from === 'kund').map((m) => m.text),
    places: readPlaceDecisions(savedOwn?.['borrowed_place']), saved: readBorrowedFacts(savedOwn?.['borrowed_facts']),
  };
  const backgroundBefore = borrowedAll.length ? evaluateBackground(borrowedAll, backgroundInput) : null;
  const backgroundText = backgroundBefore ? caseBackgroundBlock(backgroundBefore) : '';
  if (backgroundText) content.push({ type: "text", text: backgroundText });
  // The job rules (earlier mapping, active job only, address): WhatsApp always; email when JOB_SCOPE covers it
  // (_shared/job-scope.ts, the same shared rules, nothing copied). Other channels are unchanged.
  const wa = jobRulesOn(thread.data.channel, jobScopeList);
  const previousItems = ((thread.data.interpretation as { items?: JobItem[] } | null)?.items ?? []).filter(i => i && typeof i === 'object');
  if (wa) content.push({ type: 'text', text: `${jobRulesText(WHATSAPP_INTERPRET_RULES, thread.data.channel)}

AKTUELLA MOMENT (föregående tolkning):
${previousItems.length ? previousItems.map(i => `- ${i.moment_id ?? 'ej i katalog'} | ${i.moment_name} | ${i.quantity} ${i.unit}`).join('\n') : '- inga'}` });

  if (signatureOn) content.push({ type: "text", text: SIGNATURE_NAME_RULE });
  const storedList = (thread.data.interpretation as { question_list?: unknown } | null)?.question_list;
  if (listOn) content.push({ type: "text", text: questionListPrompt(readQuestionList(storedList)) });
  if (thanksOn) content.push({ type: "text", text: REPLY_NEEDED_RULE });

  try {
    const r = await callClaudeTool<Interpretation>({
      system: INTERPRET_SYSTEM, messages: [{ role: "user", content }], tool: withReplyNeededIf(thanksOn, ((t) => backgroundText ? withBorrowedCheck(t) : t)(((t) => listOn ? withQuestionAnswers(t) : t)(wa ? (signatureOn ? withSignatureName(whatsappInterpretTool()) : whatsappInterpretTool()) : signatureOn ? withSignatureName(INTERPRET_TOOL) : INTERPRET_TOOL))), maxTokens: 3000,
    });
    let out = validate(normaliseInterpretation(r.data as unknown as Record<string, unknown>) as unknown as Interpretation, new Set(body.catalog.map((m: { id: string }) => m.id)),
      priceGapOn(new Set(priceGapList), thread.data.channel) ? body.catalog : undefined);
    // CASES: what the customer confirmed or contradicted in this case counts only with their words (checked in code). No
    // borrowed fact counts as said here: not as a fact, the place, an item's or an answer's evidence.
    const background = backgroundBefore ? evaluateBackground(borrowedAll, { ...backgroundInput,
      checks: backgroundText ? parseBorrowedCheck((r.data as unknown as Record<string, unknown>)[BORROWED_CHECK_FIELD]) : [] }) : null;
    const notSaid: BackgroundFact[] = borrowedAll;
    if (notSaid.length) {
      const said = (text: unknown) => evidenceSource(text, notSaid, body.messages) !== 'hämtat';
      out = { ...out, facts: out.facts.filter((f) => said(f.text)), ...(out.place && !said(out.place) ? { place: null } : {}) };
    }

    // Quote is built in code from the catalog, never by the AI.
    let quoteNr: string | null = null;
    // QUOTE_KEEP_EDITS: set when this run saved a quote version; otherwise the previous run's values are carried.
    let kept: { ai: MergeLine[]; conflicts: PriceConflict[]; kept: PriceConflict[] } | null = null;
    const facts: string[][] = out.facts.map((f) => [f.kind, f.text]);
    if (signatureOn) {
      // Replaced only while the customer row is untouched since the mail created it, and only when the name is written
      // near the end of the customer's latest message (supabase/functions/_shared/signature-name.ts).
      const latest = body.messages.filter((m) => m.from === "kund").at(-1)?.text ?? "";
      const row = await db.from("customers").select("name,created_at,updated_at").eq("id", thread.data.customer_id).eq("company_id", companyId).maybeSingle();
      const untouched = row.data && row.data.created_at === row.data.updated_at;
      const name = untouched ? signatureName((r.data as unknown as Record<string, unknown>)[SIGNATURE_NAME_FIELD], latest, row.data!.name) : null;
      if (name) {
        const saved = await db.from("customers").update({ name }).eq("id", thread.data.customer_id).eq("company_id", companyId).eq("updated_at", row.data!.updated_at).select("id");
        if (!saved.error && saved.data?.length) facts.push(["info", signatureNameFact(name, row.data!.name)]);
      }
    }
    if (wa) {
      // The active job only, with the earlier catalog mapping kept; the address is saved only into an empty field.
      const own = out as typeof out & { job_relation?: string; customer_address?: AddressClaim; job_address?: AddressClaim };
      const customerText = body.messages.filter((m) => m.from === 'kund').map((m) => m.text).join('\n');
      const latest = body.messages.filter((m) => m.from === 'kund').at(-1)?.text ?? '';
      // A thread's first request is a new job too: nothing earlier to follow up on.
      // CASES: routing already put a different job in its own case, so in a case with an interpretation a "new request"
      // is scoped as a change and an earlier job's items in the same case are never dropped.
      const caseRelation = (relation: string | undefined) => casesOn && previous && typeof previous === 'object' && relation === 'ny_forfragan' ? 'andring' : relation;
      const scoped = scopeToActiveJob(out.items as JobItem[], body.messages, caseRelation(previousItems.length ? own.job_relation : 'ny_forfragan'));
      const stable = stabiliseMoments(scoped.items, moments.data.map((m) => ({ id: m.id, name: m.name, unit: m.unit })), previousItems, customerText, latest, caseRelation(own.job_relation));
      scoped.dropped.forEach((n) => facts.push(['warn', `Utelämnat från ett tidigare jobb: ${n}`]));
      scoped.unverified.forEach((n) => facts.push(['warn', `Inte prissatt, kunden har inte bett om det: ${n}. Kontrollera innan svaret skickas.`]));
      stable.changes.forEach((c) => facts.push(['info', c]));
      const address = addressUpdate(own.customer_address, own.job_address, customer.data?.address, body.messages);
      if (address.save) {
        const updated = await db.from('customers').update({ address: address.save }).eq('id', thread.data.customer_id).eq('company_id', companyId).or('address.is.null,address.eq.');
        if (updated.error) facts.push(['warn', 'Kundens adress kunde inte sparas']);
      }
      if (address.conflict) facts.push(['warn', `Kunden angav adressen ${address.conflict}, men kortet har ${customer.data?.address}. Kontrollera innan något ändras.`]);
      out = { ...out, items: stable.items as typeof out.items, job_address: address.site, customer_address: address.own,
        // Unverified work is for a person: the draft needs review (write-reply) and the interpretation is low confidence.
        unverified_items: scoped.unverified, ...(scoped.unverified.length ? { confidence: 'låg', auto_send_allowed: false } : {}) } as typeof out;
    }
    if (caseView) {
      // CASES: an item whose evidence is another case's words is left out with a warning. One grounded only in a
      // borrowed fact is left out silently: borrowed facts never disturb the craftsman, the AI asks the customer.
      const c = caseItems(out.items as JobItem[], caseView.parts, notSaid);
      c.elsewhere.forEach((n) => facts.push(['warn', `Utelämnat, hör till ett annat ärende i konversationen: ${n}`]));
      if (c.elsewhere.length || c.borrowed.length) out = { ...out, items: c.items as typeof out.items };
    }
    if (background) {
      // Only info lines: the facts the AI uses without asking, and those the customer confirmed here.
      const borrowedLine = borrowedFactLine(background);
      if (borrowedLine) facts.push(borrowedLine);
      confirmedFactLines(background).forEach((f) => facts.push(f));
      out = { ...out, borrowed_facts: borrowedFactsValue(background.facts), borrowed_place: background.places } as typeof out;
    }
    if (declineOn && (decline.all || decline.items.length)) {
      const { items } = withoutDeclined(out.items, decline);
      const fact = declineFact(decline);
      if (fact) facts.push(["info", fact]);
      out = { ...out, items, declined_items: decline.items, declined_all: decline.all } as typeof out;
    }
    // JOB_BANK: work still in the job without a price-list link is checked against the company's job bank. A no
    // there takes the work out of the job for this run (kept apart in job_bank_no, so a changed bank is read again
    // next time) and the reply says it is not included; work the bank does not know is kept for write-reply, which
    // asks the craftsman before the customer. Read only when such work exists; a bank that cannot be read (table not
    // applied) asks and declines nothing.
    if (jobBankOn && !decline.all) {
      const unlinked = missingPriceItems({ items: out.items }).map((i) => i.name);
      const bank = unlinked.length ? await readJobBank(db, companyId) : null;
      const split = bank ? splitByBank(unlinked, bank) : { ask: [], no: [] };
      const bankFact = jobBankFact(split.no);
      if (bankFact) facts.push(["info", bankFact]);
      out = { ...out, ...(split.no.length ? { items: withoutDeclined(out.items, { items: split.no, all: false }).items } : {}),
        [JOB_ASK_FIELD]: split.ask, [JOB_NO_FIELD]: split.no } as typeof out;
    }
    // A quote is created whenever at least one item matches the catalog,
    // also for "fragor" and "platsbesok"; the reply then gives an approximate price.
    {
      const { lines, unpriced } = buildQuoteLines(out.items, moments.data, company.data);
      unpriced.forEach((n) => facts.push(["warn", `Ej i prislista: ${n}`]));
      if (out.items.some((i) => i.moment_id)) {
        if (auth.jobId) { const job = await db.from('ai_jobs').select('state').eq('id', auth.jobId).single(); if (job.data?.state !== 'running') throw new Error('Job expired'); }
        if (keepEdits) {
          // The new version starts from the current one; a won quote, or one that cannot be read, gets no new version.
          const base = await quoteBase(db, companyId, threadId, statusBefore);
          if (base.kind === 'won') facts.push(['info', WON_QUOTE_FACT]);
          else if (base.kind === 'failed') facts.push(['warn', QUOTE_READ_FAILED]);
          else {
            // Hand edits are told from the AI's lines by the AI's own lines of its previous run (quote_ai_lines).
            // The saved version cannot be used for that: it is the merged one and already carries the hand edits.
            // Before the first run with the flag on, the latest AI version in audit_log is the AI's own lines.
            // QUOTE_EDIT_CHOICE (test mode, per channel): changed hours, quantity or price on a line also asks "Välj pris".
            const editedChoice = channelOn(await featureChannelsForCompany(flagEnv, db, companyId, "QUOTE_EDIT_CHOICE"), thread.data.channel);
            const merged = mergeQuoteLines(base.current, aiQuoteLines(previous) ?? base.lastAi, lines as MergeLine[], choices, { editedChoice });
            merged.notes.forEach((n) => facts.push(['warn', n]));
            // estim_job_quote ignores keep_settings until its SQL exists; estim_quote takes the current settings.
            const saved = auth.jobId
              ? await db.rpc('estim_job_quote', { cid: companyId, tid: threadId, payload: { lines: merged.lines, keep_settings: true } })
              : await db.rpc("estim_quote", { tid: threadId, payload: { by: "ai", nr: "auto", owners: base.owners, addOn: base.addOn, prisform: base.prisform, lines: merged.lines } });
            if (saved.error) throw new Error("quote save failed: " + saved.error.message);
            kept = { ai: lines as MergeLine[], conflicts: merged.conflicts, kept: merged.kept };
          }
        } else {
        const saved = auth.jobId
          ? await db.rpc('estim_job_quote', { cid: companyId, tid: threadId, payload: { lines } })
          : await db.rpc("estim_quote", { tid: threadId, payload: { by: "ai", nr: "auto", owners: 1, addOn: false, prisform: "ungefar", lines } });
        if (saved.error) throw new Error("quote save failed: " + saved.error.message);
        }
        const latest = await db.from("quotes").select("nr").eq("thread_id", threadId).order("version", { ascending: false }).limit(1).maybeSingle();
        quoteNr = latest.data?.nr ?? null;
      }
    }
    if (keepEdits) {
      // No version saved (won quote, failed read, nothing priced): the AI's lines are not advanced and nothing waits.
      const ai = kept?.ai ?? aiQuoteLines(previous);
      out = { ...out, ...(ai ? { quote_ai_lines: ai } : {}), price_choices: choices,
        price_conflicts: kept?.conflicts ?? [], price_kept: kept?.kept ?? priceKept(previous) } as typeof out;
    }
    if (listOn) {
      const parsed = parseQuestionAnswers((r.data as unknown as Record<string, unknown>)[QUESTION_ANSWERS_FIELD]);
      // CASES: body.messages is the case's view, so an answer written for another case never closes a question here,
      // and a borrowed fact never answers one.
      const answers = notSaid.length ? withoutBorrowedEvidence(parsed, notSaid, body.messages) : parsed;
      out = { ...out, question_list: updateQuestionList(storedList, out.follow_up_questions ?? [], answers, body.messages) } as typeof out;
    }
    // THANKS_NO_REPLY: the model's answer, kept only when its evidence is in the latest customer message (else null);
    // write-reply also needs the code guard to agree before it skips the model.
    if (thanksOn) out = { ...out, reply_needed: replyNeededAnswer(r.data, msgs.data) } as typeof out;
    const asks = out.customer_questions.map((q) => [q.question, q.answerable_now ? 1 : 0]);
    const saved = await db.from("threads").update({
      asks, facts, why: out.why, interpretation: out,
      ...(out.place && !thread.data.place ? { place: out.place } : {}),
    }).eq("id", threadId);
    if (saved.error) throw new Error("thread save failed: " + saved.error.message);
    await logAiCall({ companyId: body.company_id, requestId: body.request_id, step: "interpret-request",
      model: r.model, promptVersion: INTERPRET_VERSION, input: body, output: out,
      durationMs: r.durationMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens });
    return json({ ...out, quote_nr: quoteNr });
  } catch (e) {
    // Keep the thread usable: back to "Väntar på dig" so the user can write by hand.
    const svar = db.from("threads").update({ status: "svar" }).eq("id", threadId);
    await (keepWon ? svar.neq("status", "vunnen") : svar);
    await logAiCall({ companyId: body.company_id, requestId: body.request_id, step: "interpret-request",
      promptVersion: INTERPRET_VERSION, input: body, error: String(e) });
    return json({ error: "Kunde inte tolka förfrågan" }, e instanceof AiError ? e.status : 500);
  }
});

const QUOTE_READ_FAILED = 'Offerten kunde inte läsas, så ingen ny version sparades. Kontrollera offerten.';

type Db = AuthContext['db'];
type Rows = { data: unknown; error: { code?: string } | null };
const rowsOf = (r: Rows) => Array.isArray(r.data) ? r.data as Record<string, unknown>[] : [];
// A table, relationship or function the proposed SQL adds and that is not applied yet.
const caseSqlMissing = (e: { code?: string } | null) => !!e && ['PGRST200', 'PGRST202', 'PGRST205', '42883', '42P01'].includes(String(e.code));

/**
 * CASES: the case's own messages and the customer messages linked to it (case_message_links), each as the case sees it
 * (caseMessageParts), in the conversation's time order. Null (today's path) when the table is not there; 'failed' when
 * a read failed, never taken for "no links".
 */
async function loadCaseView(db: Db, companyId: string, threadId: string, own: ConversationMessage[]): Promise<{ messages: ConversationMessage[]; parts: CaseViewMessage[] } | 'failed' | null> {
  const columns = 'message_id,thread_id,evidence,linked_by';
  const [here, elsewhere] = await Promise.all([
    // Messages of other cases linked to this one, with the message itself.
    db.from('case_message_links').select(`${columns},messages!inner(id,thread_id,from,text,sent_at,created_at,delivery_status)`)
      .eq('company_id', companyId).eq('thread_id', threadId) as unknown as Promise<Rows>,
    // This case's messages linked to other cases: their excerpts are those cases' words.
    db.from('case_message_links').select(`${columns},messages!inner(thread_id)`)
      .eq('company_id', companyId).eq('messages.thread_id', threadId) as unknown as Promise<Rows>,
  ]);
  if (caseSqlMissing(here.error) || caseSqlMissing(elsewhere.error)) return null;
  if (here.error || elsewhere.error) return 'failed';
  const links = readCaseLinks([...rowsOf(here), ...rowsOf(elsewhere)]);
  const ownIds = new Set(own.map((m) => m.id));
  const linked = new Map<string, ConversationMessage & { thread_id: string }>();
  for (const row of rowsOf(here)) {
    const m = row['messages'] as Record<string, unknown> | null;
    if (!m || typeof m['id'] !== 'string' || typeof m['thread_id'] !== 'string' || m['thread_id'] === threadId || ownIds.has(m['id'])) continue;
    // Only what the conversation loader would read: a delivered customer message.
    if (m['from'] !== 'kund' || m['delivery_status'] !== 'sent' || typeof m['text'] !== 'string') continue;
    linked.set(m['id'], { id: m['id'], thread_id: m['thread_id'], from: 'kund', text: m['text'], sent_at: String(m['sent_at'] ?? ''), created_at: String(m['created_at'] ?? '') });
  }
  const ownRows = own.map((m) => ({ ...m, thread_id: threadId }));
  // The company's one reply is stored in the case that drafted it: the replies to messages linked here are this case's
  // too (sharedReplies), read from the cases that store those messages. A failed read is never taken for "none".
  let shared: (ConversationMessage & { thread_id: string })[] = [];
  const stores = [...new Set([...linked.values()].map((m) => m.thread_id))];
  if (stores.length) {
    const other = await (db.from('messages').select('id,thread_id,from,text,sent_at,created_at').eq('company_id', companyId).in('thread_id', stores)
      .eq('delivery_status', 'sent').in('from', ['kund', 'vv', 'ai']).order('sent_at').order('created_at').order('id').limit(2000) as unknown as Promise<Rows>);
    if (other.error) return 'failed';
    const rows = rowsOf(other).filter((m) => typeof m['id'] === 'string' && typeof m['thread_id'] === 'string' && m['thread_id'] !== threadId
      && typeof m['from'] === 'string' && typeof m['text'] === 'string')
      .map((m) => ({ id: m['id'] as string, thread_id: m['thread_id'] as string, from: m['from'] as string, text: m['text'] as string,
        sent_at: String(m['sent_at'] ?? ''), created_at: String(m['created_at'] ?? '') }));
    shared = sharedReplies(threadId, [...ownRows, ...rows], links);
  }
  const sharedIds = new Set(shared.map((m) => m.id));
  const all: (ConversationMessage & { thread_id: string })[] = [...ownRows, ...linked.values(), ...shared];
  // The loader's order (sent_at, created_at, id); without linked messages the order is the loader's own.
  if (linked.size) all.sort((a, b) => a.sent_at.localeCompare(b.sent_at) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const messages: ConversationMessage[] = [], parts: CaseViewMessage[] = [];
  for (const m of all) {
    const view = sharedIds.has(m.id) ? { seen: m.text, other: [] } : caseMessageParts(m, threadId, links);
    if (view.seen === null) continue;
    messages.push({ id: m.id, from: m.from, text: view.seen, sent_at: m.sent_at, created_at: m.created_at });
    parts.push({ from: m.from, text: view.seen, other: view.other });
  }
  return { messages, parts };
}

/**
 * CASES: background facts from the customer's other cases (the other cases of this conversation are among them) and
 * the customer card, through the pure rules of case-background.ts. Only when the customer has another case. Optional
 * context: a failed read leaves that part out and never fails the interpretation.
 */
async function loadBackground(db: Db, companyId: string, threadId: string, customerId: string, card: { place?: string | null; address?: string | null } | null): Promise<BackgroundFact[]> {
  try {
    const threads = await (db.from('threads').select('id,place,interpretation,last_message_at').eq('company_id', companyId).eq('customer_id', customerId)
      .order('last_message_at', { ascending: false, nullsFirst: false }).limit(MAX_BACKGROUND_CASES + 1) as unknown as Promise<Rows>);
    if (threads.error) return [];
    const others = rowsOf(threads).filter((t) => typeof t['id'] === 'string' && t['id'] !== threadId).slice(0, MAX_BACKGROUND_CASES);
    if (!others.length) return [];
    const quotes = await (db.from('quotes').select('thread_id,nr,version').eq('company_id', companyId).in('thread_id', others.map((t) => t['id'] as string))
      .order('version', { ascending: false }) as unknown as Promise<Rows>);
    const nr = new Map<string, string>();
    if (!quotes.error) for (const q of rowsOf(quotes)) if (typeof q['thread_id'] === 'string' && !nr.has(q['thread_id']) && q['nr'] != null) nr.set(q['thread_id'], String(q['nr']));
    // The age of a case's facts: its latest customer message (unknown counts as old, so it is asked about).
    const latest = await Promise.all(others.map((t) => db.from('messages').select('sent_at').eq('company_id', companyId).eq('thread_id', t['id'] as string)
      .eq('from', 'kund').eq('delivery_status', 'sent').order('sent_at', { ascending: false }).limit(1).maybeSingle()
      .then((m) => (m.error ? null : (m.data as { sent_at?: unknown } | null)?.sent_at), () => null)));
    const cases: PriorCase[] = others.map((t, i) => ({ threadId: t['id'] as string, quoteNr: nr.get(t['id'] as string) ?? null,
      place: typeof t['place'] === 'string' ? t['place'] : null, interpretation: t['interpretation'],
      lastActivity: typeof t['last_message_at'] === 'string' ? t['last_message_at'] : null,
      lastCustomerAt: typeof latest[i] === 'string' ? latest[i] as string : null }));
    return buildCaseBackground({ currentThreadId: threadId, cases, customer: card });
  } catch {
    return [];
  }
}

type QuoteBase = { kind: 'won' } | { kind: 'failed' }
  | { kind: 'ok'; current: MergeLine[] | null; lastAi: MergeLine[] | null; owners: number; addOn: boolean; prisform: string };
type Read = { data: Record<string, unknown> | null; error: unknown } | null;

/**
 * QUOTE_KEEP_EDITS: what the next quote version starts from. `current` is the latest version, `lastAi` the latest
 * version the AI wrote (audit_log, after.by = 'ai'). A failed read is never taken for a missing row: it saves nothing.
 */
async function quoteBase(db: AuthContext['db'], companyId: string, threadId: string, statusBefore: Read): Promise<QuoteBase> {
  if (!statusBefore || statusBefore.error) return { kind: 'failed' };
  if (statusBefore.data?.['status'] === 'vunnen') return { kind: 'won' };
  const sent: Read = await db.from('sent_quotes').select('decision').eq('thread_id', threadId).eq('company_id', companyId)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (sent?.error) return { kind: 'failed' };
  if (sent?.data?.['decision'] === 'accepted' || sent?.data?.['decision'] === 'proceeded') return { kind: 'won' };
  const current: Read = await db.from('quotes').select('version,lines,owners,add_on,prisform').eq('thread_id', threadId).eq('company_id', companyId)
    .order('version', { ascending: false }).limit(1).maybeSingle();
  if (current?.error) return { kind: 'failed' };
  if (!current?.data) return { kind: 'ok', current: null, lastAi: null, owners: 1, addOn: false, prisform: 'ungefar' };
  const row = current.data;
  const settings = { owners: Number(row['owners']) || 1, addOn: row['add_on'] === true, prisform: typeof row['prisform'] === 'string' ? row['prisform'] : 'ungefar' };
  const lines = Array.isArray(row['lines']) ? row['lines'] as MergeLine[] : null;
  const audit: Read = await db.from('audit_log').select('after').eq('company_id', companyId).in('event', ['Offert skapad', 'Offert ändrad'])
    .eq('after->>thread_id', threadId).eq('after->>by', 'ai').order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (audit?.error) return { kind: 'failed' };
  const aiVersion = Number((audit?.data?.['after'] as { version?: unknown } | null | undefined)?.version);
  if (!Number.isInteger(aiVersion)) return { kind: 'ok', current: lines, lastAi: null, ...settings };
  if (aiVersion === Number(row['version'])) return { kind: 'ok', current: lines, lastAi: lines, ...settings };
  const ai: Read = await db.from('quotes').select('lines').eq('thread_id', threadId).eq('company_id', companyId).eq('version', aiVersion).maybeSingle();
  if (ai?.error) return { kind: 'failed' };
  return { kind: 'ok', current: lines, lastAi: Array.isArray(ai?.data?.['lines']) ? ai.data['lines'] as MergeLine[] : null, ...settings };
}

/** Code-side rules: unknown moments are flagged, confidence follows the spec's table. */
function validate(d: Interpretation, ids: Set<string>, catalog?: readonly { id: string; name: string }[]) {
  const warnings: string[] = [];
  // PRICE_GAP_BOX: the catalog is passed only when the flag covers the thread's channel; an item the model left
  // unlinked but named exactly as a price-list moment is linked to it. Without the catalog nothing changes.
  const items = (catalog ? matchCatalogByName(d.items, catalog) : d.items).map((i) => {
    if (i.moment_id && !ids.has(i.moment_id)) {
      warnings.push(`Okänt moment-id ${i.moment_id} (${i.moment_name}), markerat som ej i prislista`);
      return { ...i, moment_id: null, not_in_price_list: true };
    }
    return { ...i, not_in_price_list: !i.moment_id };
  });

  // Hög: all moments in catalog and no assumptions. Medel: some quantity assumed.
  // Låg: a moment is missing or a high risk is flagged. Never autosend on låg.
  let confidence: "hög" | "medel" | "låg" = "hög";
  if (d.assumptions.length) confidence = "medel";
  if (items.some((i) => i.not_in_price_list) || d.risks.some((r) => HIGH_RISK.includes(r.type))) confidence = "låg";
  if (confidence === "låg") warnings.push("Låg säkerhet: föreslå platsbesök, aldrig autoskick");

  return { ...d, items, confidence, ai_confidence: d.confidence, auto_send_allowed: confidence === "hög", warnings };
}
