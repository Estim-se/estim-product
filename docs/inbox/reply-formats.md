# Reply formats: what email replies really look like (M1)

Evidence for the reply-trimming plan. One row per mail program and setting. Nothing here is customer data: every reply is
sent from a test mailbox to a test company and carries made-up text.

Status values: **seen** (matches the expected marker), **differs** (describe how), **not seen** (no test reply yet).
Until a row is filled in, the "expected marker" column is an assumption from public documentation, not an observation.

## Evidence review — 2026-12-11

The user approved proceeding with the replies already sent; no more manual samples are requested.
Outlook P is documented in the matrix. Gmail RF-G5 was read from Unipile: `gmail_quote` and `gmail_attr` survive,
and `body_plain` has 50 quoted lines. Its saved text still contains the quoted card. The user manually pasted the
two price rows before the Gmail boundary: those rows are new reply content, not history to deduplicate.
This is a pasted-context case, **not** proof of Gmail's select-then-reply action (the user could not perform it).
RF-G2 and RF-G3 original lookups returned 404; their saved messages contain only the new sentence, but that alone
cannot establish their client or setting. No other client coverage is claimed. M2 uses synthetic shapes rather
than copying personal names or portal links from the new sample into committed tests.

## Short path — no new mail programs needed

The full matrix below is a reference catalogue, not a task list. Only ordinary Swedish replies from **Gmail web
(RF-G1)** and **Outlook web / new Outlook (RF-O1)** are requested for M1. One reply from each is enough; do not
repeat each in both Q and P. Prefer Q for a remaining reply so we can also inspect the quoted offert mail.

- Outlook P is already observed, even though its reply was labelled RF-G1. Do not send it again.
- If a Gmail reply has already been sent, reuse it too. Otherwise the only remaining requested reply is from Gmail
  web: open estim's answer, press Reply and write `RF-G1 Tisdag passar bra.` Leave Swedish and default settings on.
- An Outlook Q reply is useful but optional. All English, plain-text, mobile, signature, forwarding, supplier and
  classic Outlook rows are optional. No installation or settings changes are required.
- Classic Outlook is Microsoft's older Windows desktop program, not Outlook on the web or new Outlook. Skip
  RF-O4–RF-O9 if it is unavailable; Apple Mail and other unavailable programs can also be skipped.

Unobserved variants stay **not seen**. They can be covered with synthetic regression cases based on documentation,
but those cases do not prove how real clients or Unipile behave. Report that limitation at the milestone review;
do not block M2 just because an optional client was not sampled. If a sampled provider removes required HTML
markers, the existing M1 stop condition still applies.

## How to send additional optional test replies

1. Use one test company with a connected mailbox. Use test mailboxes you own as the "customer".
2. A conversation always starts with the customer. From each test mailbox, write two first mails to the company, with
   different subjects so they become separate conversations (exact texts below).
3. Answer both from estim:
   - **Q**: a reply with a price quote (offert) attached (the card mail with price lines);
   - **P**: a plain reply without an offert.
4. Reply to estim's answer from the mail program in the row. Write exactly the row's code and one made-up sentence as
   the new text, for example `RF-G1 Tisdag passar bra.` The code is how the stored message is found afterwards; no
   other text is needed. Reply in **Q** for every row, and in **P** as well for the rows marked **Q+P**.
   Several rows can be sent in the same conversation, one after the other: each reply then quotes a longer history,
   which is what real conversations look like. Note the order.
   Which mailbox sends which row: the Gmail address sends both first mails and every RF-G row; the Microsoft address
   sends both first mails and every RF-O row. A reply typed with another row's code is still usable: the mail program
   is read from the markers in the mail, and the reply is recorded on the row it really belongs to.
5. Do not change the quoted text unless the row says so.
6. Note the date and time of each reply in the table, or just say which codes were sent.

Every row other than RF-G1 and RF-O1 is optional, whether or not its matrix note explicitly says *optional*.
The Q+P instructions above apply only to anyone choosing the extended survey, not to the short path.

## Exactly what to write

Copy the text as it stands. In a reply, leave the subject the mail program fills in ("Re: …" / "Sv: …") untouched;
only the first mails and RF-S1 need a subject typed in.

### First mails from the test mailbox to the company

Q and P are only names for the two conversations. These first mails are ordinary mails from the customer with nothing
attached. The price quote (offert) is attached later, to the company's answer in conversation Q.

| Conversation | Subject | Message |
|---|---|---|
| **Q** (the company will answer with an offert) | `Offertförfrågan målning RF-START-Q` | `RF-START-Q Hej! Vad kostar det att måla om ett sovrum på 12 kvm? Mvh Test Testsson` |
| **P** (the company will answer with plain text) | `Fråga om tid RF-START-P` | `RF-START-P Hej! När har ni möjlighet att komma och titta på jobbet? Mvh Test Testsson` |

### The company's answers from estim

| Conversation | Message | Attach |
|---|---|---|
| **Q** | `Hej Test! Tack för din förfrågan. Här kommer en offert på målning av sovrummet. Hör av dig om något är oklart. Mvh Testföretaget` | A quote with two or three made-up lines, e.g. "Målning väggar 12 kvm", "Målning tak", "Material" |
| **P** | `Hej Test! Vi kan komma på tisdag eller torsdag nästa vecka. Vilken dag passar dig bäst? Mvh Testföretaget` | Nothing |

If estim proposes its own draft, replace it with the text above so every test quotes the same mail.

### The replies (one per row in the matrix)

| Code | Write this as the new text | Anything else |
|---|---|---|
| RF-G1 | `RF-G1 Tisdag passar bra.` | – |
| RF-G2 | `RF-G2 Tuesday works fine.` | Gmail display language English first; switch back afterwards |
| RF-G3 | `RF-G3 Tisdag passar bra.` | Turn on "Oformaterat textläge" in the reply box (three dots, bottom right) |
| RF-G4 | `RF-G4 Tisdag passar bra.` | From the Gmail app on a phone |
| RF-G5 | `RF-G5 Den här delen undrar jag över.` | Select two lines of estim's mail with the mouse, then press Svara |
| RF-G6 | `RF-G6 Tisdag passar bra.` | Create the signature `Test Testsson, Testgatan 1` first; remove it afterwards |
| RF-G7 | `RF-G7 Skickar vidare detta till er.` | Press Vidarebefordra, send to the company's address |
| RF-O1 | `RF-O1 Tisdag passar bra.` | – |
| RF-O2 | `RF-O2 Tuesday works fine.` | Outlook display language English first; switch back afterwards |
| RF-O3 | `RF-O3 Tisdag passar bra.` | From the Outlook app on a phone; leave its default signature |
| RF-O4 | `RF-O4 Tisdag passar bra.` | Classic Outlook, default settings |
| RF-O5 | `RF-O5 Tisdag passar bra.` | Arkiv → Alternativ → E-post → Svar och vidarebefordran: "Lägg till prefix för varje rad" |
| RF-O6 | `RF-O6 Tisdag passar bra.` | Same place: "Ta med och dra in ursprunglig meddelandetext" |
| RF-O7 | `RF-O7 Tisdag passar bra.` | Same place: "Bifoga ursprungligt meddelande" |
| RF-O8 | `RF-O8 Tisdag passar bra.` | Same place: "Ta inte med ursprungligt meddelande" |
| RF-O9 | Above the quote: `RF-O9 Se svar nedan.` Inside the quoted mail, on a new line directly under the first price line: `Ja, den raden vill vi ha.` | Classic Outlook, default settings again |
| RF-O10 | `RF-O10 Skickar vidare detta till er.` | Press Vidarebefordra, send to the company's address |
| RF-A1 | `RF-A1 Tisdag passar bra.` | – |
| RF-A2 | `RF-A2 Tisdag passar bra.` | Leave "Skickat från min iPhone" |
| RF-A3 | `RF-A3 Tisdag passar bra.` | Mail → Inställningar → Skriva: "Öka citatnivå" off |
| RF-T1 | `RF-T1 Tisdag passar bra.` | – |
| RF-T2 | `RF-T2 Tisdag passar bra.` | Write the text **below** the quoted mail |
| RF-Y1 | `RF-Y1 Tisdag passar bra.` | – |
| RF-P1 | `RF-P1 Tisdag passar bra.` | – |
| RF-F1 | `RF-F1 Tisdag passar bra.` | Only possible when estim sent its answer as a new mail (mailbox change); skip otherwise |

### RF-S1, the supplier scenario (outside estim)

| Step | From → to | Subject | Message |
|---|---|---|---|
| 1 | The company's mailbox, written directly in Gmail → the second test mailbox | `Beställning färg RF-START-S` | `RF-START-S Hej! Vi vill beställa 20 liter vit väggfärg. Kan ni leverera nästa vecka? Mvh Testföretaget` |
| 2 | The second test mailbox → reply to step 1 | (leave "Re: …") | `RF-S1 Vi kan leverera vecka 3.` |

The setting names for classic Outlook are given as Microsoft documents them in Swedish and have not been checked on a
real installation.

## Matrix

| Code | Mail program | Setting or action | Mails | Expected marker (assumption) | Status | HTML marker survives provider | `body_plain` uses `>` | Stored text today | Notes |
|---|---|---|---|---|---|---|---|---|---|
| RF-G1 | Gmail web, Swedish | Default reply | Q+P | `div.gmail_quote` + `gmail_attr` line `Den … skrev …:` | not seen | | | | Stored text of three real replies of this kind kept the history (2026-12-10) |
| RF-G2 | Gmail web, English display language | Default reply | Q | `On … wrote:` | not seen | | | | |
| RF-G3 | Gmail web | Plain text mode on | Q | No HTML; `>` lines, attribution may wrap over two lines | not seen | | | | |
| RF-G4 | Gmail app (Android or iPhone) | Default reply | Q | Same as RF-G1 | not seen | | | | |
| RF-G5 | Gmail web | Select two lines of our mail, then Reply (quotes the selection) | Q | Same wrapper, shorter quote | not seen | | | | |
| RF-G6 | Gmail web | Reply with a Gmail signature set (default placement) | Q | `gmail_signature` above the quote | not seen | | | | Settles where the signature sits |
| RF-G7 | Gmail web | Forward our mail back to the company with one sentence | Q | "Forwarded message" block; must be kept whole | not seen | | | | |
| RF-O1 | Outlook web / new Outlook, Swedish | Default reply | Q+P | `<hr>` + `div#divRplyFwdMsg` with Från/Skickat/Till/Ämne | **seen** in P (2026-12-11); Q not seen | Yes: `id="appendonsend"`, `<hr>`, `id="divRplyFwdMsg"` all arrive through Unipile | No: a line of underscores, then `Från:` / `Skickat:` / `Till:` / `Ämne:` | Cut correctly by the current `Från:` rule (24 characters stored) | The reply was typed with the code RF-G1; fixture `src/test/fixtures/reply-formats/RF-O1-P.json`. Date line: `Skickat: den 11 december 2026 10:27`. No signature. |
| RF-O2 | Outlook web / new Outlook, English | Default reply | Q | Same, From/Sent/To/Subject | not seen | | | | |
| RF-O3 | Outlook mobile | Default reply | Q | `#mail-editor-reference-message-container`; "Hämta Outlook för iOS/Android" | not seen | | | | |
| RF-O4 | Classic Outlook (Windows) | Default: include original message text | Q+P | div with `border-top:solid #E1E1E1` + header block | not seen | | | | |
| RF-O5 | Classic Outlook | Replies: "Prefix each line of the original message" | Q | `>` lines, "-----Original Message-----" | not seen | | | | |
| RF-O6 | Classic Outlook | Replies: "Include and indent original message text" | Q | Indented block, header block | not seen | | | | |
| RF-O7 | Classic Outlook | Replies: "Attach original message" | Q | No quote in the body; attachment | not seen | | | | *optional* |
| RF-O8 | Classic Outlook | Replies: "Do not include original message" | Q | Nothing to cut | not seen | | | | *optional* |
| RF-O9 | Classic Outlook | **Inline answer**: write `RF-O9 Ja, tisdag.` inside the quoted card mail, next to a price line; write "Se svar nedan" above the quote | Q | Customer words inside the quote; must be kept whole | not seen | | | | The inline scenario |
| RF-O10 | Outlook web | Forward our mail back with one sentence | Q | Header block without reply text above; kept whole | not seen | | | | |
| RF-A1 | Apple Mail, Mac, Swedish | Default reply | Q+P | `blockquote type="cite"` after `10 dec. 2026 kl. 13:39 skrev …:` | not seen | | | | Attribution wording not yet observed |
| RF-A2 | Mail on iPhone, Swedish | Default reply, default signature | Q | Same + "Skickat från min iPhone" | not seen | | | | |
| RF-A3 | Apple Mail, Mac | "Increase quote level" off | Q | Attribution line without blockquote | not seen | | | | *optional* |
| RF-T1 | Thunderbird, Swedish | Default reply | Q | `div.moz-cite-prefix` + `blockquote type="cite"` | not seen | | | | *optional*; attribution wording not yet observed |
| RF-T2 | Thunderbird | Reply below the quote (bottom posting) | Q | New text after the quote; must be kept whole | not seen | | | | *optional* |
| RF-Y1 | Yahoo Mail | Default reply | Q | `div.yahoo_quoted` | not seen | | | | *optional* |
| RF-P1 | Proton Mail | Default reply | Q | `div.protonmail_quote` | not seen | | | | *optional* |
| RF-F1 | Any | Reply to our fallback mail (sent as a new mail with the conversation quoted) | P | `--- Ursprungligt meddelande ---` | not seen | | | | Already cut by the current rule (unit test) |
| RF-S1 | Gmail web → supplier mailbox | **Supplier scenario**: the company writes from Gmail, outside estim, to a second test mailbox; that mailbox replies `RF-S1 Vi kan leverera vecka 3.` | – | Quote written by the company mailbox, no estim conversation | not seen | | | | Also record how the mail is sorted (`forfragan`/`svar`/`ovrigt`) |

## Questions this evidence must answer

- Do classes and ids (`gmail_quote`, `divRplyFwdMsg`, `moz-cite-prefix`) survive the provider? If not, the HTML-marker
  layer is dropped and the plan is shown again (stop condition of M1).
- Does `body_plain` exist and use `>` for each program?
- How does our own card mail look once a program has quoted and rewrapped it (tables become many short lines)? This
  sets the normalisation for the comparison with what we sent (M4).
- The customer's first mail is quoted inside estim's answer, so a reply carries two levels of history: estim's answer
  and, inside it, the customer's own earlier words. How does each program mark the inner level, and is the customer's
  earlier text there recognised as already stored (it must not count as new words in the comparison of M4)?
- Where does each program put the signature relative to the quote?
- What does estim store today for each row, and how is RF-S1 sorted?

## What can be read without new access

`messages.text` (the stored, already cut text) and the sorting result, read-only, found by the row code. This answers
"stored text today" and the RF-S1 sorting, but not the HTML questions: the original HTML and `body_plain` are not stored.
Those need the capture script below.

## Capture script (approved by the user 2026-12-11)

`scripts/mail-capture/capture.ts`, run by hand only:

```
bun scripts/mail-capture/capture.ts <RF-code> <acc_id> <email_id>
```

One read of the named mail from Unipile with `UNIPILE_API_KEY` and `UNIPILE_API_URL` from the environment (project
secrets; no key is in the code). It saves `body` and `body_plain` to `src/test/fixtures/reply-formats/<RF-code>.json`
with mail addresses and links replaced, and refuses any mail that does not contain the given RF code. It never sends,
changes or deletes, never touches the database, never runs in CI, and prints only lengths and marker names. Names in
the mail text are not removed, so only test mailboxes with made-up text are captured. Connections through Nylas are
not covered.
