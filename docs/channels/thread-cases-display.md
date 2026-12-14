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

## Still open

- Whether a follow-up question or a new job written in a new mail thread also gets its own conversation, or whether
  step 9 may place it in an existing case.
- That a reply from the add-on's thread is delivered in the customer's existing mail thread (reply headers in
  email-send) has not been checked.
