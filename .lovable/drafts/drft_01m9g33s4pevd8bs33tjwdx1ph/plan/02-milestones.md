## Milestones

### M0 - Approval and baseline
- Explicit yes from the developer who owns the email flow (standing rule for email changes).
- Record the baseline: `bun run test` result and the golden call list in `inbound_pipeline_test.ts`.
- Stop: no approval, or the baseline is already red.

### M1 - Evidence: what replies really look like
- You send replies to the test mailbox with made-up text from: Gmail web and app (Swedish and English), Outlook web/new, classic Outlook, Outlook mobile, Apple Mail on Mac and iPhone, plus the settings in the matrix below.
- An opt-in script outside the default test globs reads those mails once through the provider and saves the raw bodies as fixtures. It needs network and the provider key, so it needs your approval under the CI policy; nothing with real customer text is saved.
- Deliverable: `docs/inbox/reply-formats.md` with one row per client and setting: seen, not seen, differs from the matrix.
- Stop: the provider strips classes/ids (then layer 2 is removed from M2 and the plan is shown again).

### M2 - Pure module and tests, nothing wired
- New `supabase/functions/_shared/mail-quote.ts` (no dependencies, small tolerant tag scanner instead of an HTML library), re-exported by `src/lib/mail-quote.ts` as `email-card.ts` is.
- Returns the text plus the rule that decided (`gmail`, `outlook-web`, `attribution`, `header-block`, `kept-forward`, `kept-text-after-quote`, …).
- Tests in `src/test/mail-quote.test.ts`, one per rule and per fixture, including: every current `stripQuoted` expectation, the Swedish Gmail line, wrapped attribution lines, forwards kept whole, text after a quote kept whole, empty or signature-only result kept whole, a customer sentence containing "skrev" or starting with "Från:" not cut, the 8,000 character limit applied after the cut.
- Acceptance: build OK, new tests pass, no existing file changed except the re-export.

### M3 - Wire behind the flag, shadow first
- `nylas-webhook` calls the new module only when `EMAIL_QUOTE_TRIM` is `shadow` or `true`. Unset: `mailText` exactly as today.
- Shadow logs only rule name, lengths and whether old and new differ (never text, addresses or subjects).
- Acceptance: golden call list unchanged with the flag unset; all email and WhatsApp tests pass; tender totals unchanged.
- Then, each with your approval: deploy `nylas-webhook`, you set `EMAIL_QUOTE_TRIM=shadow` in Edge secrets.
- Stop: golden list changes with the flag unset.

### M4 - Confirm against the mail we sent
- When the cut came from a text rule only, or the removed part is large, read the mail being answered (In-Reply-To -> `messages.rfc_message_id`, same company) and the conversation's latest messages.
- Cut only if the removed part contains our earlier text; if the removed part holds lines found in no earlier message and not in our mail layout, treat it as an inline answer and keep everything.
- A failed or empty lookup keeps today's layer result for marker cuts and keeps the whole text for uncertain cuts. The lookup can never fail an incoming mail.
- Honest limit: our card mail contains layout words that are not in `messages.text`; I will compare against a rendered copy of the layout. If that proves unreliable in tests, this milestone is reduced to "confirm only", and inline detection stays on phrase triggers.

### M5 - Live check and switch on
- Review shadow logs for a few days of real mail: which rule fired, how often old and new differ.
- You send one reply per client from M1; I check the stored text of each (test conversation only).
- You set `EMAIL_QUOTE_TRIM=true`. Rollback: unset the flag; no redeploy.
- Update `supabase/functions/_shared/AGENTS.md` with one rule for the module and flag.

## Reply formats to cover (to be verified in M1)

| Mail program | How the history is marked | Settings that change it |
|---|---|---|
| Gmail web/app | `div.gmail_quote` with `gmail_attr` line: sv `Den … skrev …:`, en `On … wrote:` | Plain text mode: `>` lines and an attribution line that may wrap over two lines; quoting a selection only; forward uses the same wrapper |
| Outlook web / new / mobile | `<hr>` + `div#divRplyFwdMsg` with From/Sent/To/Subject; `#appendonsend`; mobile `#mail-editor-reference-message-container`; "Hämta Outlook för iOS" line | Display language decides labels (Från/Skickat/Till/Ämne, Von/Gesendet/…) |
| Classic Outlook (Word HTML) | div with `border-top:solid #E1E1E1` holding the header block | Include / include and indent / prefix each line (`>` and "-----Original Message-----") / attach original / do not include; "Preface comments with" for inline answers |
| Apple Mail, iPhone | `blockquote type="cite"` after `10 dec. 2026 kl. 13:39 skrev …:` | Increase quote level off: no blockquote; signature "Skickat från min iPhone" |
| Thunderbird | `div.moz-cite-prefix` + `blockquote type="cite"` | Reply below the quote (bottom posting) |
| Yahoo, Proton | `div.yahoo_quoted`, `div.protonmail_quote` | - |
| Our own fallback mail | `--- Ursprungligt meddelande ---` | - |

Sources for the markers and settings: [quote detector reference](https://github.com/rowboatlabs/rowboat/blob/6219c48f/apps/x/apps/renderer/src/lib/email-quotes.ts), [Gmail and Outlook samples](https://github.com/freescout-help-desk/freescout/issues/4629), [localized attribution lines](https://github.com/mailgun/talon/blob/master/talon/quotations.py), [Outlook reply options](https://support.microsoft.com/en-us/outlook/change-how-the-original-message-appears-in-replies-and-forwards), [Outlook inline comments](https://support.microsoft.com/en-us/outlook/reply-with-inline-comments-within-the-original-message-text). The Apple and Thunderbird rows come from general knowledge of those programs, not from a source I read today.

## Technical details
- A border-top divider alone is not a quote (signatures use it too): it must be followed by a header block.
- Attribution line: ends with `:`, contains a date or time and a name or address, at most three joined lines.
- Only quotes at the end are removed; a quote with the customer's text after it is kept with its context.
- `messages.text` stays plain text; no customer HTML is ever rendered.

## Optional ideas
- Keep the original for 30 days in a new table (decision 2).
- One-time correction of the three stored messages (decision 3).
- Decode numeric HTML entities in `htmlToText` (separate, flag-guarded).
