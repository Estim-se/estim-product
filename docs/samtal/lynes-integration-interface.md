# Ring estim: what a telephony provider (Lynes) must deliver

**Meeting brief.** Nothing here describes Lynes' API: their endpoints, payloads, authentication and identity guarantees are unknown until they confirm them.

This is estim's side of the seam, already in the code:
- [provider/framework.server.ts](../../src/lib/samtal/provider/framework.server.ts)
- [provider/events.ts](../../src/lib/samtal/provider/events.ts)
- [provider/webhook-security.server.ts](../../src/lib/samtal/provider/webhook-security.server.ts)
- [ring/verification.ts](../../src/lib/samtal/ring/verification.ts)
- [ring/provider-bridge.server.ts](../../src/lib/samtal/ring/provider-bridge.server.ts)

No public endpoint exists or is enabled until the real specification is known.

## The flow estim supports

1. An employee calls the Ring estim number. The provider plays the greeting and records the voice note.
2. When the call is complete, the provider notifies estim. The notification must be signed or otherwise authenticated.
3. estim fetches the recording, or receives a transcript, transcribes it if needed, and runs the existing Ring estim pipeline (`ingestRingNote` → Inkorg).

## What estim needs per completed call

The provider's own fields are mapped by one adapter into this normalised event (`providerEventSchema`). The mapping is ours to write once their format is known.

| Field | Meaning | Required |
|---|---|---|
| provider event id | Unique per event; the duplicate key, so re-delivery is harmless | yes |
| provider call id | Stable id of the call, shared by all its events | yes |
| event kind | Call completed, recording ready, recording failed, transcript ready | yes |
| direction | Inbound (the employee calls the Ring estim number) | yes |
| occurred at, started at, ended at, duration | ISO time with offset; seconds | yes (duration if known) |
| **account reference** | The provider's id of the employee's own account (user, extension or SIM subscription) that placed the call | **yes, see identity** |
| business number | The Ring estim number that was called | yes |
| remote number | The employee's caller number. **Never used as identity on its own**, and never as a customer number | optional |
| recording | Recording id, an HTTPS link, content type, size, link expiry | one of recording or transcript |
| transcript | Complete transcript: language, segments with start, end, optional speaker, text | one of recording or transcript |

## Identity: the decisive questions

estim attributes a voice note to an employee and a company only through an **authenticated provider account reference** (`samtal_ring_resolve`):
- **Not accepted as identity:** caller ID, the dialled number or anything said in the call.
- **The account reference** must come from the provider's own authenticated data, not from user-editable fields.
- **Enrollment:** an employee is linked once. estim issues a one-time challenge, and the provider returns it in its own authenticated evidence together with the account reference (`VerificationEvidenceAdapter`).

**Questions for Lynes:**
1. Which stable id identifies the person or subscription that made the call (user id, extension, SIM or MSISDN subscription)? Is it in the webhook?
2. Is that id authenticated by Lynes: can a caller spoof it, for example with CLI spoofing?
3. Can Lynes deliver an enrollment verification? For example, the employee dials a code or a one-time number, and Lynes' signed event echoes estim's challenge together with the account id.
4. Can one employee belong to several companies on the same account? (estim supports a company choice, but needs to know.)

## Authentication of notifications

The estim verifier can be configured to the provider's scheme, for example an HMAC over the raw body with a timestamp, or mTLS. It already provides: a raw-body size limit, constant-time comparison, timestamp window, replay refusal and secret rotation.

**Questions for Lynes:**
- How are webhooks signed (algorithm, header, timestamp)?
- How are secrets rotated?
- What are the source IPs, and which retries apply?
- Is there a test environment and a test number?

## Recording or transcript

- **Recording:**
  - fetched server side only, from the provider's allowlisted HTTPS hosts, with their auth header;
  - at most 50 MB, with bounded redirects and timeout;
  - stored in estim's private, company-scoped storage and deleted after the company's retention.
- **Transcript:** accepted only when complete and bound to the same provider and call id.
- **Questions for Lynes:**
  - Formats (mp3, m4a or wav), link lifetime, authentication for fetching, and size limits?
  - Do they offer Swedish transcription, with speaker labels?
  - Where are recordings stored and for how long?
  - Can estim delete them, and what does the data processing agreement say?

## Greeting and number

**Questions for Lynes:**
- Can Lynes answer the Ring estim number with a prerecorded Swedish greeting and record until hang-up?
- What is the maximum length?
- Can one shared number serve many companies? Identity then comes from the account, not the number.
- What are the cost per minute and the lead time for a test number?

## What estim does after the meeting

1. Write the Lynes adapter for their confirmed format: the verifier, `normalize()` into the event above, and the recording headers.
2. Write the enrollment evidence adapter, if Lynes supports verification.
3. Add a provider webhook route behind a flag. It stays disabled until the adapter has been tested with real signed test events.
4. Test one real call end to end before any claim that the telephone demonstration works.
