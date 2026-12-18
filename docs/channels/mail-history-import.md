# Read the company's earlier mail at connection (plan item 23, proposed, not built)

Decisions (the user, 2026-12-16): at most 3 months back and at most 200 mails; last in the build order.

Nothing here is built. It changes the mail channel and needs new tables, so it is built from the main project after
the mail owner's yes and a reviewed SQL proposal.

## What it does
- When a mailbox is connected the owner may tick "Låt estim läsa igenom tidigare mejl" (off by default, own consent
  text). Without the tick nothing is read.
- A background job (the pattern of tender_jobs: one step per hop, a lease, resumable) lists the mailbox's sent mails
  of the last 3 months, newest first, at most 200, through the provider that owns the connection
  (_shared/mail-provider.ts), and reads each one with readBounded.
- Per mail one model call returns suggestions only: a style example (greeting, tone, length, sign-off, with customer
  names, addresses, phone numbers and e-mail addresses removed in code before saving), jobs the company does
  (for the job bank, source 'mejl') and prices given.
- Suggestions are saved in new tables and shown under Inställningar. A person approves each job and price before it
  enters the job bank (company_job_bank) or the price list (estim_import_prices, as the price import does). Style
  examples can be read, edited and removed, and write-reply reads the approved ones the way it reads the price list.
- The company can switch it off; that deletes the stored examples and pending suggestions.

## Wording to the customer
"Ingen AI tränas på era mejl. Det som läses blir poster i ert eget företags databas: exempel på hur ni skriver, jobb
ni gör och priser ni gett. AI:n läser dem när den skriver, på samma sätt som prislistan. Ni kan se, ändra och ta bort
allt under Inställningar, och stänga av det när ni vill." The text must be checked against the build before release.

## Tables (to be written as docs/channels/mail-history-import.sql)
- mail_history_jobs: company_id, connection id, state, cursor, read count, consent (who, when), lease.
- mail_style_examples: company_id, text (cleaned), approved, source message id (hashed).
- mail_history_suggestions: company_id, kind ('jobb' | 'pris'), payload, state ('ny' | 'godkänd' | 'avvisad').
All with RLS through my_company(); only the server writes jobs and suggestions.

## Flag
MAIL_HISTORY_IMPORT, part email, off by default, test mode (docs/feature-flags.md).

## Open thoughts (the user, 2026-12-16; nothing decided, taken up when this is built)
- The limit: is it 3 months OR 200 mails, and is 200 more than needed? Proposal to decide on: read in rounds instead
  of one fixed amount. A first round of about 50 sent mails (newest first), then stop and show what was found. Both
  numbers stay as ceilings ("whichever comes first"), so a busy mailbox stops at the count and a quiet one at the time.
- When it is "enough": not a mail count but what came out of it. A round that adds few new jobs or prices (for
  example fewer than 3 new suggestions from 25 mails) means more reading gives little, so it stops by itself. Only
  mails the company wrote to a customer about a job count; newsletters, receipts and internal mail are skipped before
  any model call and never count against the limit.
- Too few mails in 3 months for a proper list: do not read further back silently. Tell the owner what was found
  ("Vi hittade 6 jobb och 4 priser i 18 mejl") and let them choose "Läs längre tillbaka" (for example up to 12
  months, same count ceiling). The owner's choice each time, covered by the same consent text.
- Style (how the company usually answers, to steer the AI's wording) is its own later feature but shares this read,
  so the read keeps style examples apart from jobs and prices from the start. Style needs far fewer mails than the
  job and price list (some 20 to 30 varied replies: first answer, quote, follow-up, a no), so it should not drive the
  limit; pick examples spread over kinds of reply rather than the newest ones.
- Cost and time grow with every mail (one model call each), which is the other reason for rounds over one big read.
