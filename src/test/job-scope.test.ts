import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JOB_SCOPE_CHANNELS, jobRulesOn, jobRulesText } from '../../supabase/functions/_shared/job-scope';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';

// Job scope (JOB_SCOPE, part email): email uses WhatsApp's job rules from the same source; WhatsApp is unchanged.

// prompts.ts imports the Deno model client, so the rules are read from its text rather than imported.
const prompts = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/prompts.ts'), 'utf8').replace(/\r\n/g, '\n');
const RULES = /export const WHATSAPP_INTERPRET_RULES = `([\s\S]*?)`;/.exec(prompts)?.[1] ?? '';

describe('jobRulesOn', () => {
  it('always applies to WhatsApp, and to email only when the flag covers email', () => {
    expect(jobRulesOn('wa', [])).toBe(true);
    expect(jobRulesOn('wa', ['email'])).toBe(true);
    expect(jobRulesOn('email', [])).toBe(false);
    expect(jobRulesOn('email', ['email'])).toBe(true);
    expect(jobRulesOn('sms', ['email'])).toBe(false);
    expect(jobRulesOn('form', ['email'])).toBe(false);
    expect(jobRulesOn(null, ['email'])).toBe(false);
  });
});

describe('jobRulesText', () => {
  it('reads the shared rules', () => {
    expect(RULES).toContain('job_relation');
  });

  it('gives WhatsApp the rules exactly as written', () => {
    expect(jobRulesText(RULES, 'wa')).toBe(RULES);
  });

  it('gives email the same rules under a channel-neutral heading', () => {
    const email = jobRulesText(RULES, 'email');
    expect(email).not.toContain('WHATSAPP');
    expect(email.startsWith('JOBBREGLER FÖR TOLKNINGEN')).toBe(true);
    expect(email.replace('JOBBREGLER FÖR TOLKNINGEN', 'WHATSAPP-REGLER FÖR TOLKNINGEN')).toBe(RULES);
  });
});

describe('the flag', () => {
  it('is a test-mode flag whose parts are the channels that can be added', () => {
    expect(FEATURE_FLAGS.JOB_SCOPE.parts).toEqual([...JOB_SCOPE_CHANNELS]);
  });
});
