# Show only the new text of an email reply

## Goal
When a customer replies by email, the conversation shows only what they wrote now. Earlier mails that their mail program appended are left out, with no "show earlier mail" control. A customer's own words must never be removed: when unsure, the whole text is kept.

## What was confirmed today
- Received mail is cut once, when it arrives (`mailText` -> `stripQuoted` in `supabase/functions/_shared/nylas.ts`, called from `nylas-webhook`). Only the cut plain text is stored in `messages.text`; the original HTML is not stored anywhere in estim. A wrong cut is therefore permanent in estim (the mail itself stays in the company's mailbox).
- The current rule knows `På … skrev`, `On … wrote:`, `Från:`/`From:`, two "original message" separators and `>` lines.
- Live data, last 30 days: 11 received mails, 3 with history left in (2,900-3,400 characters, about 160 lines, 2-4 lines of new text). All three have the line `Den tors 10 dec. 2026 kl 13:39 skrev …:`, the Swedish Gmail wording, which the rule does not know. All three arrived today.
- The inbox renders `messages.text` line by line (`src/components/estim/message.tsx`), so it shows whatever was stored.

Not confirmed: why the history is so long now. Likely the new card mails, which become many short lines when quoted and flattened; I have not compared with older replies.

## Approach
A new pure module decides the cut in layers, each layer only allowed to keep more text, never less:

```text
raw body (HTML or plain)
  1. forward?  -> keep everything
  2. HTML markers of the mail program (most reliable)
  3. text rules: attribution line, header block, separator, trailing ">" lines
  4. safety checks: text after the quote, empty result, "see answers below"
  5. confirm against the mail we sent (same conversation) when the cut is uncertain
  -> new text, or the whole text when any check fails
```

Behind a new Edge flag `EMAIL_QUOTE_TRIM` (unset = today's behaviour, byte for byte). Values: `shadow` (store as today, log only which rule would cut and the lengths) and `true`. No schema change, no change to sending, n8n, WhatsApp or the AI functions.

## Where this can go wrong
- **Inline answers in classic Outlook**: the customer types inside the quoted mail, without any marker. No structure reveals it. Mitigation is the confirmation in milestone 4 plus phrase triggers; some cases will be kept whole (history visible) and a rare one could still be cut.
- **Providers may alter the HTML**: I have not seen a raw body from Unipile or Nylas, so I cannot say that classes and ids such as `gmail_quote` survive. Milestone 1 settles it; if they do not, layer 2 is dropped and the text rules carry the work.
- **Languages**: Swedish, English, Norwegian, Danish, German and Finnish wording is planned. Other languages work only through HTML markers, otherwise the history stays visible.
- **Signature placed under the quote** (an Outlook and Gmail setting): counts as text after the quote, so the whole mail is kept.
- **Short replies that look like headers**: today one line starting with `Från:` cuts the mail; the new rule needs at least three header labels together.
- **Tests in this sandbox**: the isolated test launcher could not create its network namespace here last time. Required evidence must then come from CI on the pull request.
- **Edge secrets and manual sends**: I cannot set Edge Function secrets or send replies from Gmail, Outlook or a phone. Those steps are yours.

## Decisions I have assumed (say if you want otherwise)
1. Cut when the mail arrives, as today, not when it is shown.
2. No stored copy of the original. Safer alternative: a new table holding the original text for 30 days, so a wrong cut can be repaired. It needs SQL through the main project (a draft cannot change the schema).
3. The three existing messages stay as they are. Optional: a one-time correction of stored text, shown to you row by row before any write.

## Working method (milestones)
One milestone at a time, each its own pull request to `main`, started only after the previous one is merged and you have approved. Each ends with its acceptance checks reported as passed, failed or not run. A stop condition halts the work and is reported; code is never changed to get past the review gate.
