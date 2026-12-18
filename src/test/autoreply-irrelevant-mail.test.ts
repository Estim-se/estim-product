// Irrelevant automatic replies (email and WhatsApp share interpret-request): zero job items never raise the job's
// confidence to "hög" (supabase/functions/_shared/job-confidence.ts), and a mail triage calls a reply without a
// header match to one of our threads is not a conversation (mail-identity.ts unverifiedReplyClaim). Legitimate
// greetings, confirmations and clarification questions stay eligible through the unchanged reply-safety check.
// The pipeline side (no auto-send proof) is in email-triage-known-customer.test.ts. Synthetic data only.
import { describe, expect, it } from 'vitest';
import { jobConfidence, HIGH_RISK } from '../../supabase/functions/_shared/job-confidence';
import { verifiedReplyKind, type ReplySafetyInput } from '../../supabase/functions/_shared/reply-safety';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const identityModule = '../../supabase/functions/_shared/mail-identity.ts';
const { unverifiedReplyClaim } = await import(/* @vite-ignore */ identityModule) as {
  unverifiedReplyClaim: (category: string | null | undefined, match: unknown) => boolean;
};

const inList = { not_in_price_list: false };
const missing = { not_in_price_list: true };
const conf = (over: Partial<Parameters<typeof jobConfidence>[0]>) =>
  jobConfidence({ items: [], assumptions: [], risks: [], modelConfidence: 'låg', ...over });

describe('job confidence: zero job items never upgrade it', () => {
  it('the reported financing sales mail (no items, the model said låg, not a job request) stays låg', () => {
    expect(conf({ modelConfidence: 'låg' })).toBe('låg');
  });

  it.each(['medel', 'låg', undefined, 'okänd', null])('marketing or spam without items is never hög (model: %s)', model => {
    expect(conf({ modelConfidence: model })).not.toBe('hög');
  });

  it('no items keeps the model\'s own confidence and can only lower it', () => {
    expect(conf({ modelConfidence: 'hög' })).toBe('hög');
    expect(conf({ modelConfidence: 'medel' })).toBe('medel');
    expect(conf({ modelConfidence: 'hög', assumptions: ['antal'] })).toBe('medel');
    expect(conf({ modelConfidence: 'hög', risks: [{ type: 'asbest' }] })).toBe('låg');
  });

  it('a genuine inquiry follows the existing price table, whatever the model said', () => {
    expect(conf({ items: [inList], modelConfidence: 'låg' })).toBe('hög');
    expect(conf({ items: [inList], assumptions: ['8 spotlights'] })).toBe('medel');
    expect(conf({ items: [inList, missing], modelConfidence: 'hög' })).toBe('låg');
    for (const type of HIGH_RISK) expect(conf({ items: [inList], risks: [{ type }], modelConfidence: 'hög' })).toBe('låg');
  });

  it('interpret-request uses the shared rule for every channel', () => {
    const edge = readFileSync(resolve(__dirname, '../../supabase/functions/interpret-request/index.ts'), 'utf8');
    expect(edge).toContain('jobConfidence({ items, assumptions: d.assumptions, risks: d.risks, modelConfidence: d.confidence })');
    expect(edge).not.toMatch(/let confidence[^=]*= "hög"/);
    expect(edge).toContain('auto_send_allowed: confidence === "hög"');
  });
});

describe('a mail called a reply needs a header match to one of our threads', () => {
  it.each([
    ['the financing mail (no thread)', 'svar', null],
    ['a cold "Re:" follow-up from a sender with an open thread', 'svar', { kind: 'new_thread', suggestedMergeThreadId: 't0' }],
    ['a spoofed reply to our message', 'svar', { kind: 'new_thread', suggestedMergeThreadId: 't0' }],
  ])('%s is unverified', (_name, category, match) => {
    expect(unverifiedReplyClaim(category, match)).toBe(true);
  });

  it('a header-matched reply, a new inquiry, or a mail triage did not see is not affected', () => {
    expect(unverifiedReplyClaim('svar', { kind: 'join', threadId: 't0', matchedBy: 'our_message_id' })).toBe(false);
    expect(unverifiedReplyClaim('forfragan', null)).toBe(false);
    expect(unverifiedReplyClaim(null, null)).toBe(false);
  });
});

// Unchanged: a verified question or acknowledgement may still be sent automatically even when the job is låg.
const SIG = 'Elfirman i Borås AB';
const base: ReplySafetyInput = {
  text: '', signature: SIG, latestCustomer: '', followUpQuestions: 0, recommendedAction: 'fragor',
  warnings: 0, needsReview: false, attachments: 0, documents: 0,
};
const kind = (text: string, over: Partial<ReplySafetyInput> = {}) => verifiedReplyKind({ ...base, text: `${text}\n\n${SIG}`, ...over });

describe('legitimate replies stay eligible through reply safety', () => {
  it('a greeting and an appointment confirmation from an existing customer get a plain acknowledgement', () => {
    expect(kind('Hej Anna! Tack för ditt meddelande.', { latestCustomer: 'Hej! Tack för senast.' })).toBe('kvittens');
    expect(kind('Tack för ditt svar!', { latestCustomer: 'Tisdag passar bra för oss.' })).toBe('kvittens');
  });

  it('a WhatsApp clarification question is a verified question', () => {
    expect(kind('Hur många spotlights gäller det?', { latestCustomer: 'Vi vill byta spotlights i köket.', followUpQuestions: 1 })).toBe('fraga');
  });

  it('a price, a time or a commitment still needs a person', () => {
    expect(kind('Det kostar 4 500 kr.', { latestCustomer: 'Vad kostar det?' })).toBeNull();
    expect(kind('Vi kommer på tisdag klockan 8.', { latestCustomer: 'När kan ni komma?' })).toBeNull();
    expect(kind('Hej!', { needsReview: true })).toBeNull();
  });
});
