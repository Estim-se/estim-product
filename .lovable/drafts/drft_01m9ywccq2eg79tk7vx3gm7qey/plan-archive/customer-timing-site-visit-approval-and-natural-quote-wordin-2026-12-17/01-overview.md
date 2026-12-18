# Customer timing, site-visit approval and natural quote wording

## Goal and scope

Make customer replies more natural without inventing availability, initiating visits on the craftsman's behalf or obscuring the price basis. Scope: the three topics discussed on 17 December, not the earlier backlog. No application changes made.

## Confirmed decisions

- A clearly unconfirmed reference to the customer's requested time should not, by itself, produce a timing warning.
- The AI may recommend a site visit internally, but cannot independently propose one to the customer.
- The craftsman can reject the visit as unnecessary or select a date and time before adding a proposal to the customer draft.
- The AI must not independently ask the customer to suggest times. Company-selected times come first.
- Explain the quote's basis naturally in the conversation, not through a mandatory standard sentence or a detached material disclaimer.
- Preserve human approval, calculations, delivery and unrelated email and WhatsApp behaviour.

## Verified starting point

Timing warnings require evidence; the separate `REPLY_DEFER_OK` send check does not recognise the reported sentence. Its saved warning cause remains unverified.

`write-reply` lets AI interpretation drive visits and requests for times. `ProceedCard` offers reusable person-selected times. Prompts mandate the existing material boilerplate. Earlier chat confirms the material-inclusion rule, not the exact new sentence. The question-list workspace projection provides a pattern for the internal box.

## Implementation order

### 1. Narrowly recognise unconfirmed customer-time acknowledgements

First identify the conversation and inspect its warnings and customer message read-only. Distinguish timing warnings from automatic-send checks.

Recognise only acknowledgements that refer to a time actually requested by the customer, explicitly leave it unconfirmed, and promise neither availability nor a response deadline. The reported sentence qualifies only if the customer's own message supports “next week in the mornings”. Do not exempt every sentence containing “check” or “return with an answer”.

Use the verified rule in the timing-warning check and, only within the existing acknowledgement opt-in, automatic-reply classification. Removing that warning must not clear other warnings or make an otherwise unsafe draft sendable. Invented times, bookings, “we can come”, “that works” and promised deadlines retain their checks.

### 2. Give the craftsman control over site visits

Add an internal box above the draft in the desktop inbox, phone thread view and Home review. Show it only when the feature covers the channel and the interpretation recommends a visit.

Show the actual job, “Platsbesök rekommenderas”, “Inget platsbesök behövs”, date/time selection and an action adding the proposal to the draft, without sending. Never hard-code the example job.

Before the craftsman acts, the customer draft must not say “we would like to make a site visit” or ask for visit times. It may acknowledge the job and say that the company will review the information and return with next steps.

If the craftsman rejects the visit:

- Dismiss the recommendation for the current job scope, without adding visit text, overwriting a person's draft or automatically restarting the AI.
- Subsequent AI rewrites must respect that decision and not recommend the same visit repeatedly.
- A materially changed job may warrant a fresh internal recommendation, still requiring a new person-selected time before a proposal.
- Do not remove unrelated warnings or imply that rejecting a visit proves the work is safe.

If the craftsman selects valid times and explicitly adds the proposal, create an editable draft asking whether the selected time works. Do not confirm, book or automatically send it. Replacing existing person's text requires confirmation.

Reuse existing date/time and draft actions where suitable, but keep this initial recommendation distinct from the “customer wants to proceed” card. Previously approved proposals remain valid context, not permission to invent new availability.

### 3. Explain the quote basis naturally

Replace the boilerplate behind its own flag. Give the AI content requirements, not a sentence to copy: connect the price to the customer's information and actual pricing basis in a concise, conversational price paragraph.

Illustrative wording, not a fixed template:

> Vi har tagit fram en prisuppskattning utifrån de uppgifter du har lämnat, med standardmaterial från vår prislista som underlag. Om omfattningen eller materialvalen ändras kan priset behöva justeras.

For an actual quote, a natural opening can be “Vi har tagit fram en offert utifrån det du har berättat …”. Use the appropriate term for an estimate. Say a quote has been prepared only when one exists, and never imply it is attached or sent unless true.

For a craftsman-selected fixed/final quote, describe the information and agreed scope without implying unilateral changes to the agreed price. Mention a specific important assumption only when supported and relevant. Preserve the exact-product exception and the ban on generic material inclusion.

Allow varied natural wording. Do not repeatedly announce that a quote has been prepared when the same quote was already received. Do not append the paragraph to unrelated follow-ups such as insurance questions or thank-yous. Update all affected prompt locations so old and new instructions cannot conflict. Validate factual meaning and pricing safety, not an exact opening.

### 4. Flags and isolation

Register separate default-off flags with email and WhatsApp parts:

- `CUSTOMER_TIME_ACK`, under “Priser i AI-utkast”: grounded customer-time acknowledgements. Automatic-send eligibility also respects the existing acknowledgement opt-in.
- `VISIT_PERSON_CHOICE`, under “Inkorgen”: internal recommendation, rejection and person-selected proposal.
- `QUOTE_BASIS_TEXT`, under “Priser i AI-utkast”: natural quote/estimate-basis explanation.

Follow `docs/feature-flags.md` at every entry point. With a flag off or channel uncovered, preserve existing prompts, checks and views. Read only the relevant company's choices. A failed optional recommendation read hides the box and never authorises an AI proposal.

Do not set secrets, choose test companies, deploy functions or send real messages while preparing the draft.

### 5. Tests and review

Add deterministic regression tests using synthetic conversations and fakes:

- Grounded, unconfirmed “next week in the mornings”: no timing warning from that acknowledgement.
- Missing customer evidence, invented availability, bookings, new times or response deadlines: remain unverified.
- A safe acknowledgement beside an unsafe sentence: no blanket exemption.
- AI-recommended visit without person-selected time: no new customer proposal or request for times.
- Valid selected time: editable proposal, no send, no silent replacement of existing text.
- Rejected visit: respected on rewrite for the same scope, no draft overwrite, unrelated warnings retained.
- Flags off and email-only/WhatsApp-only selection: other paths unchanged.
- Estimate versus fixed/final quote, exact-product exception, unrelated follow-ups and alternative natural wording.
- Recommendation projection: company-scoped, channel-filtered, no read while off, hidden on failure.

Use `bun run test`, at most two workers. Report isolation blockers without bypassing them or claiming passing tests. Read the final automatic build result.

Check recommendation, rejection and time selection on desktop and phone. Distinguish synthetic UI checks from signed-in checks; never use production records as regression fixtures.

## Technical details

- Keep acknowledgement verification in a shared pure helper; never trust a model-declared reply type alone.
- Preserve model selection, output limits, transport, retries and complete-history loading.
- Project only the recommendation fields needed for the internal box under company RLS; do not expose raw interpretation in normal workspace rows.
- Keep selected times and proposals in the existing person-edited draft flow. No calendar integration or booking system is planned.
- Before implementing durable rejection, verify whether existing company-scoped persistence can record the decision bound to job scope without overwriting interpretation or manual text. Browser storage is not the source of truth. If no suitable mechanism exists, prepare a reviewed SQL proposal for the main project and leave durable rejection blocked, rather than treating a temporary hide as complete.
- Preserve all send restrictions: busy state, sender approval, empty drafts, review requirements and WhatsApp's 24-hour window.
- This draft cannot change schema, policies, buckets or migrations. No changes to n8n, receiving pipelines, Nylas delivery, calculations, tender logic or document delivery are planned.
- Update feature documentation and open tasks when implementation starts. Keep this plan in the ignored Lovable plan area, outside the repository.

## Release and acceptance

After review and required checks, merge only with approval. Deploy the changed existing AI function from the main project and publish the app separately. Enable email parts for the chosen test company first; verify WhatsApp independently before enabling its parts.

Acceptance: grounded acknowledgements avoid unnecessary timing warnings; the AI cannot independently initiate visits; the craftsman can reject a recommendation or select a time and review the proposal; price explanations sound natural and distinguish estimates from fixed/final quotes.

Live verification depends on access to the affected conversation, main-project deployment and explicit flag activation. Durable rejection may additionally depend on reviewed main-project SQL if existing persistence is unsuitable. Presenting this plan authorises no live changes.
