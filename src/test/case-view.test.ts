// Cases (#362 step 3): what one case sees of a message (supabase/functions/_shared/case-view.ts). Synthetic data only.
import { describe, expect, it } from 'vitest';
import { caseItems, caseMessageParts, caseMessageText, type CaseLink, EXCERPT_JOIN, readCaseLinks, sharedReplies } from '../../supabase/functions/_shared/case-view.ts';
import { buildCaseBackground } from '../../supabase/functions/_shared/case-background.ts';

const text = 'Vi tar 6 uttag i köket. Laddboxen ska sitta i garaget, 11 kW. Tack!';
const m = { id: 'm1', thread_id: 'A', text };
const link = (o: Partial<CaseLink>): CaseLink => ({ message_id: 'm1', thread_id: 'B', evidence: [], linked_by: 'ai', ...o });

describe('caseMessageText: a message stored in the case', () => {
  it('without links the text is returned unchanged, byte for byte', () => {
    const odd = { ...m, text: '  Hej!\n\n\n  Två   mellanslag  ' };
    expect(caseMessageText(odd, 'A', [])).toBe(odd.text);
    // Links of other messages, and a link to this very case, change nothing.
    expect(caseMessageText(odd, 'A', [link({ message_id: 'm2', evidence: ['Hej'] }), link({ thread_id: 'A', evidence: ['Hej'] })])).toBe(odd.text);
  });

  it('leaves out the excerpts linked to other cases', () => {
    const links = [link({ evidence: ['Laddboxen ska sitta i garaget, 11 kW.'] })];
    expect(caseMessageText(m, 'A', links)).toBe('Vi tar 6 uttag i köket. Tack!');
    expect(caseMessageParts(m, 'A', links).other).toEqual(['Laddboxen ska sitta i garaget, 11 kW.']);
  });

  it('a person link to another case carries no excerpt and removes nothing', () => {
    expect(caseMessageText(m, 'A', [link({ linked_by: 'person', evidence: [] })])).toBe(text);
  });

  it('joins overlapping excerpts of two cases', () => {
    const links = [link({ evidence: ['Laddboxen ska sitta'] }), link({ thread_id: 'C', evidence: ['sitta i garaget, 11 kW.'] })];
    expect(caseMessageText(m, 'A', links)).toBe('Vi tar 6 uttag i köket. Tack!');
    expect(caseMessageParts(m, 'A', links).other).toEqual(['Laddboxen ska sitta i garaget, 11 kW.']);
  });

  it('removes every whole-word occurrence of a repeated excerpt, never part of a longer word', () => {
    const repeated = { ...m, text: 'Laddbox i garaget. Jag vill ha uttag. Laddbox nummer två. Laddboxar finns.' };
    expect(caseMessageText(repeated, 'A', [link({ evidence: ['Laddbox'] })])).toBe('i garaget. Jag vill ha uttag. nummer två. Laddboxar finns.');
    // "ja" is not cut out of "jag".
    const short = { ...m, text: 'Ja, jag tar uttagen.' };
    expect(caseMessageText(short, 'A', [link({ evidence: ['Ja'] })])).toBe(', jag tar uttagen.');
  });

  it('an excerpt linked to two other cases is removed once', () => {
    const links = [link({ evidence: ['Laddboxen ska sitta i garaget, 11 kW.'] }), link({ thread_id: 'C', evidence: ['Laddboxen ska sitta i garaget, 11 kW.'] })];
    expect(caseMessageText(m, 'A', links)).toBe('Vi tar 6 uttag i köket. Tack!');
  });

  it('is null when nothing of the message is left for the case', () => {
    expect(caseMessageText({ ...m, text: 'Laddboxen, tack.' }, 'A', [link({ evidence: ['Laddboxen, tack'] })])).toBeNull();
  });

  it('an excerpt that is not in the text removes nothing', () => {
    expect(caseMessageText(m, 'A', [link({ evidence: ['solceller på taket'] })])).toBe(text);
  });
});

describe('caseMessageText: a message linked to the case', () => {
  it('sees only its own excerpts, in the order of the message', () => {
    const links = [link({ evidence: ['11 kW', 'Laddboxen ska sitta i garaget'] })];
    expect(caseMessageText(m, 'B', links)).toBe(`Laddboxen ska sitta i garaget${EXCERPT_JOIN}11 kW`);
    const apart = [link({ evidence: ['Tack!', 'Laddboxen ska sitta i garaget'] })];
    expect(caseMessageText(m, 'B', apart)).toBe(`Laddboxen ska sitta i garaget${EXCERPT_JOIN}Tack!`);
    // The rest of the message is the other case's words.
    expect(caseMessageParts(m, 'B', apart).other).toEqual(['Vi tar 6 uttag i köket.', ', 11 kW.']);
  });

  it('an excerpt linked to two cases is seen by both', () => {
    const links = [link({ evidence: ['Laddboxen ska sitta i garaget'] }), link({ thread_id: 'C', evidence: ['Laddboxen ska sitta i garaget'] })];
    expect(caseMessageText(m, 'B', links)).toBe('Laddboxen ska sitta i garaget');
    expect(caseMessageText(m, 'C', links)).toBe('Laddboxen ska sitta i garaget');
    expect(caseMessageText(m, 'A', links)).toBe('Vi tar 6 uttag i köket. , 11 kW. Tack!');
  });

  it('a person link sees the full text', () => {
    expect(caseMessageText(m, 'B', [link({ linked_by: 'person' })])).toBe(text);
    expect(caseMessageParts(m, 'B', [link({ linked_by: 'person' })]).other).toEqual([]);
  });

  it('is null when the excerpts are not in the text, or when the message is neither stored nor linked here', () => {
    expect(caseMessageText(m, 'B', [link({ evidence: ['solceller'] })])).toBeNull();
    expect(caseMessageText(m, 'B', [link({ evidence: [] })])).toBeNull();
    expect(caseMessageText(m, 'D', [link({ evidence: ['Tack!'] })])).toBeNull();
    expect(caseMessageText(m, 'B', [])).toBeNull();
  });
});

describe('readCaseLinks', () => {
  it('keeps valid rows and drops malformed ones', () => {
    expect(readCaseLinks([
      { message_id: 'm1', thread_id: 'B', evidence: ['a', '', 3, 'b'], linked_by: 'ai', messages: { thread_id: 'A' } },
      { message_id: 'm1', thread_id: 'C', evidence: null, linked_by: 'person' },
      { message_id: 'm1', thread_id: 'C', evidence: ['a'], linked_by: 'model' },
      { message_id: 1, thread_id: 'C', evidence: ['a'], linked_by: 'ai' },
      null, 'x',
    ])).toEqual([
      { message_id: 'm1', thread_id: 'B', evidence: ['a', 'b'], linked_by: 'ai' },
      { message_id: 'm1', thread_id: 'C', evidence: [], linked_by: 'person' },
    ]);
    expect(readCaseLinks(null)).toEqual([]);
    expect(readCaseLinks({})).toEqual([]);
  });
});

describe('caseItems', () => {
  const links = [link({ evidence: ['Laddboxen ska sitta i garaget, 11 kW.'] })];
  const view = (caseId: string) => {
    const p = caseMessageParts(m, caseId, links);
    return p.seen === null ? [] : [{ from: 'kund', text: p.seen, other: p.other }];
  };
  const uttag = { moment_name: 'Byte av uttag', evidence: 'Vi tar 6 uttag i köket' };
  const laddbox = { moment_name: 'Laddbox', evidence: 'Laddboxen ska sitta i garaget' };

  it('a word that belongs to another case never grounds an item here', () => {
    expect(caseItems([uttag, laddbox], view('A'))).toEqual({ items: [uttag], elsewhere: ['Laddbox'], borrowed: [] });
    expect(caseItems([uttag, laddbox], view('B'))).toEqual({ items: [laddbox], elsewhere: ['Byte av uttag'], borrowed: [] });
  });

  it('keeps an item without evidence, with too short evidence, or with evidence found nowhere (the existing rules decide)', () => {
    const items = [{ moment_name: 'X', evidence: null }, { moment_name: 'Y' }, { moment_name: 'Z', evidence: 'kW' }, { moment_name: 'W', evidence: 'solceller på taket' }];
    expect(caseItems(items, view('A'))).toEqual({ items, elsewhere: [], borrowed: [] });
  });

  it('an item grounded only in a borrowed fact is not priced', () => {
    const background = buildCaseBackground({ currentThreadId: 'A', cases: [{ threadId: 'old', interpretation: { facts: [{ kind: 'info', text: 'Badrummet är 6 kvm' }] } }] });
    const golv = { moment_name: 'Golvvärme', evidence: 'Badrummet är 6 kvm' };
    expect(caseItems([uttag, golv], view('A'), background)).toEqual({ items: [uttag], elsewhere: [], borrowed: ['Golvvärme'] });
    // Once the customer writes it in this case it grounds the item.
    const said = [...view('A'), { from: 'kund', text: 'Badrummet är 6 kvm.', other: [] }];
    expect(caseItems([golv], said, background).items).toEqual([golv]);
  });

  it('the company\'s messages never ground an item', () => {
    const company = [{ from: 'vv', text: 'Laddboxen ska sitta i garaget', other: [] }, ...view('A')];
    expect(caseItems([laddbox], company).elsewhere).toEqual(['Laddbox']);
  });
});

describe('sharedReplies: the one company reply is seen by the case it answered', () => {
  const at = (id: string, thread: string, from: string, time: string) => ({ id, thread_id: thread, from, sent_at: `2026-12-01T${time}:00Z`, created_at: `2026-12-01T${time}:00Z` });
  const conversation = [
    at('a1', 'A', 'kund', '09:00'), at('a2', 'A', 'vv', '09:10'), at('b1', 'B', 'kund', '09:20'), at('b2', 'B', 'vv', '09:25'),
    at('a3', 'A', 'kund', '10:00'), at('a4', 'A', 'ai', '10:10'), at('a5', 'A', 'kund', '11:00'), at('a6', 'A', 'vv', '11:10'),
  ];
  const links = [link({ message_id: 'a3', thread_id: 'B', evidence: ['laddboxen'] })];

  it('the reply in A to a message linked to B is B\'s too', () => {
    expect(sharedReplies('B', conversation, links).map(m => m.id)).toEqual(['a4']);
  });

  it('a reply in A that answers only A\'s messages is not B\'s: before the link, or after A\'s next customer message', () => {
    const ids = sharedReplies('B', conversation, links).map(m => m.id);
    expect(ids).not.toContain('a2');
    expect(ids).not.toContain('a6');
    expect(sharedReplies('B', conversation, [])).toEqual([]);
    // A's own messages are never "shared" with A, and B's reply b2 answered B's own message, not one stored in A.
    expect(sharedReplies('A', conversation, links)).toEqual([]);
  });

  it('a person link anchors too, and a message stored in the case counts as about it', () => {
    expect(sharedReplies('B', conversation, [link({ message_id: 'a5', thread_id: 'B', linked_by: 'person' })]).map(m => m.id)).toEqual(['a6']);
    // b1 (stored in B) is followed by A's reply a4 only after A's own a3 came in: not B's.
    expect(sharedReplies('B', conversation.filter(m => m.id !== 'b2'), []).map(m => m.id)).toEqual([]);
  });
});
