// Plan item 11: a draft a person writes from an empty box is remembered as their own, so it can be shown without
// "Väntar på dig" (flag OWN_DRAFT_NO_LABEL). The mark goes when the AI writes the draft again.
import { afterEach, describe, expect, it } from 'vitest';
import { forgetOwnDraft, isOwnDraft, markOwnDraft, startsOwnDraft } from '@/lib/own-draft';

afterEach(() => sessionStorage.clear());

describe('a person\'s own draft', () => {
  it('starts when someone types into an empty box while the AI is not writing', () => {
    expect(startsOwnDraft({ text: '' }, 'Hej!')).toBe(true);
    expect(startsOwnDraft({ text: '  ' }, 'Hej!')).toBe(true);
    expect(startsOwnDraft({ text: 'AI:ns text' }, 'AI:ns text!')).toBe(false);
    expect(startsOwnDraft({ text: '', busy: true }, 'Hej!')).toBe(false);
    expect(startsOwnDraft({ text: '' }, '  ')).toBe(false);
    expect(startsOwnDraft(undefined, 'Hej!')).toBe(false);
  });

  it('is remembered per conversation and forgotten again', () => {
    markOwnDraft('t1');
    markOwnDraft('t1');
    expect(isOwnDraft('t1')).toBe(true);
    expect(isOwnDraft('t2')).toBe(false);
    forgetOwnDraft('t1');
    expect(isOwnDraft('t1')).toBe(false);
  });

  it('survives broken storage content', () => {
    sessionStorage.setItem('estim:own-drafts', '{oj');
    expect(isOwnDraft('t1')).toBe(false);
    markOwnDraft('t1');
    expect(isOwnDraft('t1')).toBe(true);
  });
});
