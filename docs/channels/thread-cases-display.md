# Cases: one conversation in the inbox, separate cases underneath

Decided for steps 9–11 (flag `CASES`), on top of the proposed SQL in `thread-cases.sql`. It replaces the earlier plan
where every add-on became its own inbox card.

## Decisions

- **Underneath, a case is still a thread.** An add-on (`thread_cases.kind = 'tillagg'`) keeps its own quote, its own
  number and its own AI context, so the AI never reads prices from the other quote. Only the parent quote's lines are
  given to the add-on as read-only background, so a reply can say what is already included. Nothing in quotes,
  drafts, sending or the tender engine changes shape, and the SQL in `thread-cases.sql` is used as it is.
- **In the inbox, an add-on written in the same mail thread shows in the same conversation as its parent quote**, so
  the craftsman sees what it is about: one card, messages in time order, one section per quote ("Offert #1002",
  "Tillägg #1003").
- **An add-on written in a new mail thread gets its own conversation**, linked with the label "Tillägg till #1002".
- **The draft follows the latest customer message.** The conversation preselects the case that step 9 routed the
  latest customer message to ("Svarar på: Tillägg #1003"), and the craftsman can switch. When the routing was not
  certain, the draft shows a notice to check it, and an automatic send is never made on an uncertain routing.

## Routing (step 9)

Built in `supabase/functions/_shared/case-routing.ts` (rules), `case-classify.ts` (the model call) and the email adapter
in `inbound-pipeline.ts`, behind `CASES` (part `email`).

- **The same mail thread stays in its case's family.** In-Reply-To/References pointing at a message of a case (one the
  company sent, or the customer's own from the same address) is the signal. A small classifier then decides: a
  follow-up question stays (on a won case through `estim_case_receive` mode `keep_status`, so it stays `vunnen` and
  shows unanswered); a change to an open case stays (the normal interpretation makes a new version); a change to a won
  case becomes a new add-on thread, linked with `estim_case_route` kind `tillagg`; a new job becomes a new case.
- **A new mail thread joins a case only on a safe signal** that code verifies: a quote number in the text that belongs
  to exactly one of this customer's cases (`#1002`, `offert 1002`), or a reply to something the company sent.
  Otherwise it is a new conversation; the classifier's guess (an open case only) is stored as
  `suggested_merge_thread_id`, so the existing "Slå ihop tråd" card offers it, and the draft says "Gäller eventuellt #1002,
  kontrollera".
- **Never a guess into a won case, and a completed case never receives**: a message for it becomes a new case linked
  with kind `uppfoljning`.
- Every thread the routing creates records `routed_by` and `routing_confidence` (1 for a rule, 0.8 when the classifier
  decided, 0.5 for a fallback without a usable answer). A route the classifier decided, an uncertain one and one into a
  won case record no sender proof for `CHANNEL_AUTOREPLY`, so their drafts are never sent automatically. Only a new case
  decided by rule for a customer without any case may go out as a normal new conversation.
- The classifier answer is rejected when its case is not in the list it was shown or its evidence is not in the
  message; the route then falls back to its rule. A failed read retries; a missing table or function (SQL not applied)
  takes today's path.

## Replies

A reply stays in the customer's mail thread: email-send answers the latest customer mail of the thread, and an add-on
thread created by the routing starts with the customer's mail that it answers.
