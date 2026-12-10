# Show only the new text of an email reply

## Goal
When a customer replies by email, the conversation shows only what they wrote now. Earlier mails that their mail program appended are left out, with no "show earlier mail" control. A customer's own words must never be removed: when unsure, the whole text is kept. Trimming must also never take away the context that mail sorting (`triage-email`) uses to tell a customer from a supplier or a private sender.

## What was confirmed
- **Where the cut happens.** Received mail is cut once, on arrival: `mailText` → `stripQuoted` in `supabase/functions/_shared/nylas.ts`, called once in `nylas-webhook/index.ts:285` for both Nylas and Unipile. Only the cut plain text is stored in `messages.text`, and the original HTML is not stored in estim.
- **Repair is possible.** A wrong cut can be repaired without a new table. `messages.provider_message_id` is stored, so the provider can return the mail by id while the connection is active and the mail still exists. This is not possible after the mailbox is disconnected or the mail deleted.
- **The plain part is discarded.** Unipile returns both `body` (HTML) and `body_plain`, but `body: html || plain` discards the plain part whenever there is HTML (`_shared/unipile.ts:274`).
- **Entities.** `htmlToText` decodes only five named entities, so a header like `Fr&#229;n:` matches no rule.
- **The current rule removes customer text.** `På .{5,120} skrev` matches "På mötet skrev ni att …", and a single line starting with `Från:` cuts the rest of the mail.
- **Live data, last 30 days.** 3 of 11 received mails kept their history. All three contain the Swedish Gmail line `Den tors 10 dec. 2026 kl 13:39 skrev …:`, and all three arrived today.
- **Triage sees the cut text.** Triage reads the same cut text (`inbound-pipeline.ts:455-460`). It has only the categories `forfragan`, `svar` and `ovrigt`, no supplier-reply or private category, and is not told who started the conversation.
- **Our sent mail can be rebuilt.** `email-send` builds the card mail with `renderQuoteCardEmailHtml` from `messages.text` + `sent_quotes.snapshot` (both stored), or with `renderHtml` without a quote (`email-send/index.ts:473`). What the customer received can therefore be rebuilt and compared.
- **Deno tests are not run in CI.** `nylas_test.ts`, `mail_test.ts` and `inbound_pipeline_test.ts` (with the golden call list) run locally only, with `deno test`, and are reported as local runs. CI runs only the Vitest suite.

Not confirmed: why the history is so long now. `htmlToText` turns every `</div>` and `</tr>` into a line break, so the tables of our card mails become many short lines once quoted. One M1 fixture settles it.

## Approach
A new pure module decides the cut in layers. Each layer may only keep more text, never less:

```text
raw body (HTML) + body_plain when present
  1. forward?  -> keep everything
  2. HTML markers of the mail program (language-independent)
  3. body_plain: a trailing ">" block confirms where the quote starts
  4. structural and text rules: attribution line, header block (>= 3 labels), separator
  5. safety checks: text after the quote (known signatures excepted), empty result, "see answers below"
  6. context: quote written by the company's own mailbox and no estim thread -> keep whole
  7. compare the removed part with the mail we sent and the stored messages -> any added words: keep whole
  -> { text, rule, removedChars, quoteAuthorIsMailbox, replyToUnknownMail }
```

The module changes only the stored and displayed text. Triage keeps receiving the text it gets today, so sorting cannot become worse because of trimming.

It sits behind a new Edge flag `EMAIL_QUOTE_TRIM`. Unset means today's behaviour, byte for byte. The values are `shadow` (store as today, log only the rule, lengths and whether old and new differ) and `true`. There is no schema change, and sending, n8n, WhatsApp and the AI prompts are not changed.

## Where this can go wrong
- **Inline answers in classic Outlook.** The removed part is compared word by word with what we sent and with the conversation's stored messages. What we sent is the card mail rebuilt from `messages.text` + `sent_quotes.snapshot`.
  - Words in the quote found in none of these count as added by the customer, and the whole text is kept.
  - No similarity percentage is used, because a short inline answer ("Ja, tisdag" in a 3,000-character quote) barely moves one.
  - Text the customer removed from the quote is ignored.
  - When the quoted mail is not one estim knows, there is nothing to compare with and the whole text is kept.
  - Remaining risk: whitespace and layout changes made by mail programs. The M1 fixtures set the normalisation.
- **Providers may alter the HTML.** M1 settles whether classes and ids survive. If they do not, layer 2 is dropped and layers 3, 4 and 7 do the work.
- **Languages.** No complete list exists. Detection rests on language-independent signals: HTML markers, the structural rule and the comparison with our sent mail.
  - Structural rule: an attribution line has a date or time, a name or address and a trailing `:`. A header block is at least 3 `Label: value` lines, one of which is an address and one a date.
  - Word lists from talon (Apache 2.0, attributed) plus sv/no/da/de/fi are only an extra signal.
  - Other languages fall back to the structural rule, otherwise the history stays visible.
- **Signatures.** A known trailing signature does not count as text after the quote: `gmail_signature`, a line with `-- `, "Skickat från min iPhone" or "Hämta Outlook för iOS". An unknown signature placed under the quote keeps the whole mail. M1 checks Gmail's default placement.
- **Replies to mail estim never saw.** When the company wrote directly from Gmail, the quote is the only context. Layer 6 keeps the whole text when the quote's author is the company mailbox and the mail joins no estim thread.
- **Retries.** Layer 7 reads the database, so a retry can cut differently from the first attempt. That is harmless because a retry can only keep more text.
- **Tests.** Vitest evidence comes from CI and Deno evidence from a local run. The isolated test launcher may not work in this sandbox.
- **Steps that are yours.** Edge secrets, deploys and manual sends are the user's steps.

## Decisions assumed
1. Cut on arrival, as today.
2. No stored copy of the original. Repair works by fetching again from the provider by `provider_message_id`. The fallback for M4 is the only case that could need a new table.
3. The three existing messages stay as they are. Optional: a one-time correction by fetching again from the provider, shown row by row before any write.

## Working method
One milestone at a time, each its own pull request to `main`, started only after the previous one is merged and approved. Each milestone ends with its checks reported as passed, failed or not run. A stop condition halts the work and is reported. Code is never changed just to get past the review gate.

## Milestones

### M0 – Approval and baseline
- Explicit yes from the developer who owns the email flow.
- Record the baseline:
  - `bun run test`;
  - a local `deno test` for `nylas_test.ts`, `mail_test.ts` and `inbound_pipeline_test.ts`, including the golden call list.
- Stop if there is no approval or the baseline is already red.

### M0.5 – Fix the attribution line (no flag, small PR)
- Replace `På .{5,120} skrev` and `On … wrote:` in `stripQuoted` with one attribution rule. The line (or up to 3 joined lines) must contain a date or time and end with `skrev …:` or `wrote:`.
- The rule covers:
  - Gmail: `Den tors 10 dec. 2026 kl 13:39 skrev …:`;
  - Apple: `10 dec. 2026 kl. 13:39 skrev …:`;
  - the earlier `På … skrev …:`;
  - English.
- Tests in `nylas_test.ts`:
  - all current expectations still pass;
  - the three real formats are cut, wrapped lines too;
  - "På mötet skrev ni att …" and "Den offert ni skrev om …" are not cut.
- Decided by the user: no flag, on the condition that it is clearly an improvement and nothing that works today gets worse.
- Proof of that condition, required before deploy:
  - no existing test expectation is edited or removed; only new ones are added;
  - a read-only run of the old and the new rule over every stored email message in `messages.text`: the new rule may cut more only in the three known messages, and the difference is shown to the user (counts and rule, no customer text);
  - every case the old rule cut and the new one keeps is listed. Expected: only lines without a date or time, such as "På mötet skrev ni att …". An attribution line without a date or trailing `:` would stay visible (history shown, no text lost).
- Acceptance: the Deno tests pass locally and `bun run test` passes in CI. Deno tests that cannot be run are reported as not run, and the deploy waits.
- Stop: an existing expectation has to change, or the stored-message run shows a new cut outside the three known messages. Report it; do not deploy.
- Rollback: redeploy `nylas-webhook` from the previous commit. Text already cut can only be restored by fetching the mail again from the provider (not yet tried).
- This fixes the failures seen so far and does not replace M1–M5.

### M1 – Evidence: what replies really look like
- **Test replies.** The user sends replies with made-up text from:
  - Gmail web and app (sv/en);
  - Outlook web/new, classic Outlook and Outlook mobile;
  - Apple Mail on Mac and iPhone;
  - plus the settings in the matrix.
- **Supplier scenario.** The test company writes to a "supplier" address directly from Gmail, outside estim, and the supplier replies. Record what estim stores and how triage sorts it, with today's code and no flag.
- **Inline scenario.** One classic Outlook reply with an inline answer inside our card mail.
- **Capture script.** An opt-in script outside the default test globs reuses the existing provider fetch. It saves `body` and `body_plain` as fixtures with headers and addresses removed. It needs network and the provider key, so it needs approval under the CI policy.
- **Deliverable.** `docs/inbox/reply-formats.md`, with one row per client and setting: seen, not seen, or differs from the matrix. It also records:
  - whether `body_plain` uses `>`;
  - how our card mail looks once quoted and rewrapped by each client.
- **Stop** if the provider strips classes and ids. Layer 2 is then removed and the plan is shown again.

### M2 – Pure module and tests, nothing wired
- New `supabase/functions/_shared/mail-quote.ts`, with no dependencies and a small tolerant tag scanner. It is re-exported by `src/lib/mail-quote.ts` so that Vitest in CI runs the tests.
- It has its own entity decoding, named and numeric.
- It returns `{ text, rule, removedChars, quoteAuthorIsMailbox, replyToUnknownMail }`. The mailbox address, thread match and comparison texts are passed in, and the module does no I/O.
- The comparison (layer 7) is a pure function: normalised word diff of the removed part against the given texts, with a small allowance for mail-program furniture ("[Name]" prefixes, header labels).
- Tests in `src/test/mail-quote.test.ts`, one per rule and per fixture:
  - every M0.5 expectation;
  - forwards kept whole;
  - text after a quote kept whole, while a known trailing signature does not count;
  - an empty or signature-only result kept whole;
  - a customer sentence with "skrev" or starting with `Från:` not cut;
  - a header block counting only with at least 3 labels;
  - `Fr&#229;n:` recognised;
  - a quote by the company mailbox with no thread match kept whole;
  - a one-word inline answer inside our quote kept whole;
  - a pure quote of our card mail cut;
  - the 8,000-character limit applied after the cut.
- Acceptance: build OK, the new tests pass in CI, and no existing file is changed except the re-export.

### M3 – Wire behind the flag, shadow first
- With the flag unset, `nylas-webhook` calls `mailText` exactly as today.
- With `shadow` or `true`:
  - the module also runs;
  - `body_plain` is passed through, with Unipile parsing gaining a separate `bodyPlain` field and `body` unchanged;
  - layer 7 is not run yet; uncertain text-rule cuts keep the whole text.
- Triage always receives today's `mailText` result. Only the `text` stored with `true` comes from the module.
- Shadow logs only the rule name, lengths, whether old and new differ, and the two context booleans. It never logs text, addresses or subjects.
- Acceptance:
  - the golden call list is unchanged with the flag unset (local `deno test`);
  - all email and WhatsApp tests pass;
  - tender totals are unchanged.
- Then, each with the user's approval: deploy `nylas-webhook`, and the user sets `EMAIL_QUOTE_TRIM=shadow`.
- Stop if the golden list changes with the flag unset.

### M4 – Compare with what we sent
- Runs for every cut whose quoted mail can be found through In-Reply-To or References → `messages.rfc_message_id`, same company. The headers are read from `msg.headers`, not `threadHeaders`, which is set only at `inboundLevel() >= 2`.
- Rebuild what was sent:
  - with a quote attached: `renderQuoteCardEmailHtml` from `messages.text` + `sent_quotes.snapshot`;
  - otherwise `renderHtml`;
  - then convert with the module's HTML-to-text, normalise, and leave out the portal link.
  - The conversation's latest stored messages are added as further comparison text.
- Added words beyond the furniture allowance mean an inline answer, and the whole text is kept.
- A missing, failed or empty lookup keeps the whole text for text-rule cuts and the layer result for HTML-marker cuts. The lookup can never fail an incoming mail.
- Tests:
  - our card mail rewrapped as in the Outlook and Gmail fixtures from M1 is still recognised;
  - the inline fixture from M1 is kept whole;
  - a lookup failure never drops a mail.
- Stop if rebuilt cards do not match the M1 fixtures after normalisation. Report it before wiring. The fallback is a new table holding the sent plain text, which needs schema SQL in a docs PR.

### M5 – Live check and switch on
- Review the shadow logs for a few days: which rule fired, and how often old and new differ.
- The user sends one reply per client from M1, plus the supplier and inline scenarios. The stored text of each is checked, in test conversations only.
- The user sets `EMAIL_QUOTE_TRIM=true`. Rollback is to unset the flag, with no redeploy.
- Add one rule for the module and flag to `supabase/functions/_shared/AGENTS.md`.

## Reply formats to cover (verified in M1)

| Mail program | How the history is marked | Settings that change it |
|---|---|---|
| Gmail web/app | `div.gmail_quote` with a `gmail_attr` line: sv `Den … skrev …:`, en `On … wrote:`; `body_plain` with `>` | Plain text mode; attribution line wrapped over two lines; quoting a selection; forward uses the same wrapper |
| Outlook web / new / mobile | `<hr>` + `div#divRplyFwdMsg` with From/Sent/To/Subject; `#appendonsend`; mobile `#mail-editor-reference-message-container` | Display language sets the labels |
| Classic Outlook (Word HTML) | div with `border-top:solid #E1E1E1` + header block | Include / indent / prefix (`>`, "-----Original Message-----") / attach original / do not include; "Preface comments with" for inline answers |
| Apple Mail, iPhone | `blockquote type="cite"` after `10 dec. 2026 kl. 13:39 skrev …:` | Increase quote level off; "Skickat från min iPhone" |
| Thunderbird | `div.moz-cite-prefix` + `blockquote type="cite"` | Bottom posting |
| Yahoo, Proton | `div.yahoo_quoted`, `div.protonmail_quote` | – |
| Our own fallback mail | `--- Ursprungligt meddelande ---` | – |

**Provider-side cleaning was rejected.** Nylas Clean Messages removes sign-off phrases and returns an empty result for forwards. Unipile documents no such feature, and new connections use Unipile.

**Sources:**
- [quote detector reference](https://github.com/rowboatlabs/rowboat/blob/6219c48f/apps/x/apps/renderer/src/lib/email-quotes.ts)
- [Gmail and Outlook samples](https://github.com/freescout-help-desk/freescout/issues/4629)
- [talon, localized attribution lines](https://github.com/mailgun/talon/blob/master/talon/quotations.py)
- [Outlook reply options](https://support.microsoft.com/en-us/outlook/change-how-the-original-message-appears-in-replies-and-forwards)
- [Outlook inline comments](https://support.microsoft.com/en-us/outlook/reply-with-inline-comments-within-the-original-message-text)
- [Nylas Clean Messages](https://developer.nylas.com/docs/reference/api/messages/clean-messages/)

The Apple and Thunderbird rows come from general knowledge of those programs.

## Technical details
- A border-top divider alone is not a quote; it must be followed by a header block.
- An attribution line ends with `:`, contains a date or time and a name or address, and spans at most three joined lines.
- Only quotes at the end are removed.
- The word diff ignores whitespace, line breaks, quotation marks and `>` prefixes. Only insertions count; deletions do not.
- `messages.text` stays plain text, and no customer HTML is rendered.

## Separate plan (not part of this one): mail sorting
Triage should tell a customer request from a supplier reply, a private mail and other mail, and know who started the conversation:
- a new `leverantor`/`privat` handling;
- the signals `quoteAuthorIsMailbox` and `replyToUnknownMail` from this module, given to triage;
- a check that automatic email replies (`CHANNEL_AUTOREPLY`) can never answer such mail.

It touches the triage prompt and the pipeline, needs its own approval from the email-flow owner, and starts after M3, when the signals exist.

