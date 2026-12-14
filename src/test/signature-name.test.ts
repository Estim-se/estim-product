import { describe, expect, it } from 'vitest';
import { SIGNATURE_NAME_FIELD, signatureName, signatureNameFact, withSignatureName } from '../../supabase/functions/_shared/signature-name';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';

// Customer name from the signature (CUSTOMER_NAME_SIGNATURE, part email). The model only proposes; code decides.

const maria = 'Hej!\n\nVi renoverar badrummet och vill ha golvvärme.\n\nKan ni ge ett pris på båda delarna?\n\nHälsningar\nMaria Ek\nSjöbovägen 31, Borås\n073-987 65 43';

describe('signatureName', () => {
  it('takes a name written on its own line near the end of the latest message', () => {
    expect(signatureName('Maria Ek', maria, 'Dennis S')).toBe('Maria Ek');
    expect(signatureName('  maria   ek ', maria, 'Dennis S')).toBe('maria ek');
    expect(signatureName('Sara Lindqvist', 'Hej! Vad kostar det?\nVänliga hälsningar\nSara Lindqvist\n070-123 45 67', 'Dennis S')).toBe('Sara Lindqvist');
    expect(signatureName('Johan Berg', 'Hej,\nKan ni komma nästa vecka?\nMvh Johan Berg', null)).toBe('Johan Berg');
    expect(signatureName('Anne-Marie O’Neil', 'Tack!\nAnne-Marie O’Neil', 'x')).toBe('Anne-Marie O’Neil');
  });

  it('refuses a name that is not in the message, only inside a word, or far from the end', () => {
    expect(signatureName('Anna Svensson', maria, 'Dennis S')).toBeNull();
    expect(signatureName('Ek', 'Hej\nVi har en ekparkett\nMvh', 'x')).toBeNull();
    const far = `Maria Ek\n${Array.from({ length: 12 }, (_, i) => `rad ${i}`).join('\n')}`;
    expect(signatureName('Maria Ek', far, 'x')).toBeNull();
  });

  it('refuses anything that does not look like a name, or is already the name', () => {
    for (const bad of [null, 7, '', 'M', 'Maria Ek 073-987', 'info@firma.se', 'www.firma.se', 'A B C D E', 'x'.repeat(61)]) {
      expect(signatureName(bad, maria, 'Dennis S')).toBeNull();
    }
    expect(signatureName('Maria Ek', maria, 'maria  ek')).toBeNull();
  });

  it('words the fact with the sender name it replaced', () => {
    expect(signatureNameFact('Maria Ek', 'Dennis S')).toBe('Kundnamnet hämtades från signaturen: Maria Ek (avsändarnamn i mejlet: Dennis S)');
    expect(signatureNameFact('Maria Ek', ' ')).toBe('Kundnamnet hämtades från signaturen: Maria Ek');
  });
});

describe('the tool and the flag', () => {
  // Shaped like INTERPRET_TOOL (_shared/prompts.ts imports Deno-only code, so the real one is not imported here).
  const INTERPRET_TOOL = { name: 'save_interpretation', description: 'x', input_schema: { type: 'object', properties: { summary: { type: 'string' }, items: { type: 'array' } }, required: ['summary'] } as Record<string, unknown> };

  it('adds the field to a copy of the tool and leaves the original as it is', () => {
    const before = JSON.stringify(INTERPRET_TOOL);
    const tool = withSignatureName(INTERPRET_TOOL);
    expect((tool.input_schema['properties'] as Record<string, unknown>)[SIGNATURE_NAME_FIELD]).toMatchObject({ type: 'string' });
    expect(JSON.stringify(INTERPRET_TOOL)).toBe(before);
    expect(Object.keys(tool.input_schema['properties'] as object)).toEqual([...Object.keys(INTERPRET_TOOL.input_schema['properties'] as object), SIGNATURE_NAME_FIELD]);
  });

  it('is a test-mode flag for email only', () => {
    expect(FEATURE_FLAGS.CUSTOMER_NAME_SIGNATURE.parts).toEqual(['email']);
  });
});
