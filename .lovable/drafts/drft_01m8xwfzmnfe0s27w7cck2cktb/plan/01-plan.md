# Inbox thread view: smoother desktop and mobile

Scope: the new-look Inbox thread view (`ThreadV2` in `src/components/estim/v2/inbox-v2.tsx`) and its reply panel (`Composer`). Frontend only, except step 10. Email, WhatsApp delivery, AI prompts, matching and quote logic stay unchanged.

## Steps, in build order

1. **"Visa tidigare meddelanden" threshold**
   - Today one fixed constant (`VISIBLE_RECENT`) decides how many messages show, on all screen sizes.
   - Change it to 20 on desktop and 10 on mobile, using the same breakpoint the Inbox already uses for its mobile layout.
   - Keep the rule that the count is fixed when the thread opens, so new messages don't collapse older ones while you read.

2. **Open at the newest message, with the draft open below it**
   - Today the view scrolls the last message to the bottom of the screen. On mobile the fixed reply panel then covers that message.
   - New behaviour on both sizes: the open draft sits in the normal flow directly under the last message. Opening a thread scrolls so the bottom of the draft is in view.
   - Scroll again after the draft and messages have their final height, and when a draft arrives while you are at the bottom.

3. **Compact draft only after scrolling clearly away**
   - Watch how far the open draft is from the visible area. Switch to a compact bar pinned at the bottom only when the draft is out of view *and* you have scrolled at least about 40% of the screen height past it.
   - Switch back to open, in place, as soon as the draft is visible again near the bottom. Use separate on and off thresholds so small scrolls up and down never cause flicker.
   - Tapping the compact bar scrolls down to the draft instead of opening a second copy.

4. **Sticky top header on desktop too (recommended: yes)**
   - Use the mobile sticky band on desktop as well: name, job and channel, with Ring, Offert and "…" always visible.
   - When expanded, the band shows a short summary: customer and job facts, open questions and "Förberett för dig" chips. It replaces scrolling back to the top. The same applies on mobile.

5. **Make "Kund och jobb" and "Förberett för dig" look finished**
   - Restyle them like the reference: one card with icon rows (Kund, Adress, Önskar, Omfattning as a checklist of open questions). Then "Förberett för dig" as a list with green ticks and buttons ("Visa utkast Offert", plus attachments).
   - Replace the full-width "Visa allt" row with a small text link in the card header. It still opens the existing "Kund och jobb" sheet.

6. **New message after the draft is sent**
   - When there is no pending draft (status other than svar/oppnad), show an empty normal message box instead of only the status card. The status card becomes a one-line note above it.
   - Sending uses the existing send action and channel adapter, so delivery rules such as the WhatsApp 24-hour rule still apply. Needs a check that a free-text send path exists for each channel. If one is missing, the box sends only where the existing path allows it and explains why elsewhere.

7. **AI button: turn what you typed into a draft**
   - Add a sparkle button inside the message box, as in the reference. It sends the typed text as instructions to the existing draft-writing step and replaces the box contents with the result. Undo is available.
   - This uses the existing AI reply function unchanged, if it already accepts instructions or feedback text. If it doesn't, this step stops and asks for approval, because it would change an AI function.

8. **Minimal draft design**
   - Restyle the Composer to the reference: a light rounded box and plain text. Attachments become small chips, and the send button is a round arrow with a microphone if one is supported.
   - All current functions (edit, attachments, quote link, send, discard and AI toggle) move into one compact "…" menu or small icon buttons. Nothing is removed.

9. **Overview before the messages (recommended: yes)**
   - On opening a thread, show the summary view from the reference first. It has a title ("Svara …"), the request card, "Förberett för dig" with actions, and the message box at the bottom.
   - A "Visa konversationen (N meddelanden)" row opens the full message list, which follows steps 1–3.
   - Open straight in the conversation when the latest message is unread from the customer and no draft exists, so quick replies stay one tap.

10. **Archive and delete**
    - Add "Arkivera" and "Ta bort" to the "…" menu, both with a confirmation. Add an "Arkiverade" filter so archived threads can be restored.
    - **This needs a database change.** `threads` has no archived or deleted column today. A draft can't change the schema, so this step is a SQL proposal in `docs/**/*.sql` for approval and is applied from main. It would add `threads.archived_at` and a company-scoped delete or soft-delete function. The UI is built behind that and stays hidden until the column exists.

## Open question
- Item 5 in your list ("Utkastet måste …") was cut off. What should it say?

## Technical details
- Breakpoint: reuse the Inbox's existing mobile media query. Use `useSyncExternalStore` with `matchMedia` so server and browser render the same.
- Draft visibility: an `IntersectionObserver` on the in-flow draft, plus a scroll distance from its top for the compact threshold. Remove the fixed `--v2-panel-h` bottom padding once the draft is in the normal flow.
- Tests next to the existing inbox tests: `collapsedCount` with 20/10, the compact-threshold helper (on/off hysteresis), and "no pending draft shows an empty composer". Run with `bun run test`.
- No changes to the shared Inbox ordering, the real store's data shape, or the email/WhatsApp edge functions.
