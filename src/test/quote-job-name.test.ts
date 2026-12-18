import { describe, expect, it } from 'vitest';
import { chosenJobName, cleanJobName, quoteJobName } from '@/lib/quote-job-name';

describe('the quote names the job it is about (QUOTE_JOB_NAME)', () => {
  it('uses the interpretation job title before the mail subject', () => {
    expect(quoteJobName('Installation av spotlights i badrum', 'Re: Uttag och laddbox')).toBe('Installation av spotlights i badrum');
  });
  it('falls back to the subject without reply prefixes, and never to nothing', () => {
    expect(quoteJobName('', 'Re: Sv: Uttag och laddbox')).toBe('Uttag och laddbox');
    expect(quoteJobName(null, 'Uttag och laddbox')).toBe('Uttag och laddbox');
    expect(quoteJobName(undefined, 'Re:')).toBe('Re:');
    expect(quoteJobName('   ', '')).toBe('');
  });
  it('lets a person\'s name win, and an emptied name fall back to the automatic one', () => {
    expect(chosenJobName('Spotlights i köket', 'Installation av spotlights', 'Re: Uttag')).toBe('Spotlights i köket');
    expect(chosenJobName('   ', 'Installation av spotlights', 'Re: Uttag')).toBe('Installation av spotlights');
    expect(chosenJobName(null, '', 'Re: Uttag')).toBe('Uttag');
  });
  it('keeps a typed name on one line and at most 120 characters', () => {
    expect(cleanJobName('  Spotlights \n i   köket ')).toBe('Spotlights i köket');
    expect(cleanJobName('a'.repeat(300))).toHaveLength(120);
  });
});
