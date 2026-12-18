// Quote keep edits (supabase/functions/_shared/quote-merge.ts, flag QUOTE_KEEP_EDITS): which channels it covers and how
// the AI's fresh lines are merged into the current quote version without losing what a person changed by hand.
import { describe, expect, it } from 'vitest';
import {
  aiQuoteLines, handPriceText, listPriceText, mergeQuoteLines, parsePriceChoice, priceChoiceNames, priceChoiceSums, priceChoiceWarnings, priceChoices,
  priceConflicts, priceKept, priceSum, quoteKeepEditsChannels, quoteKeepEditsOn, type MergeLine,
} from '../../supabase/functions/_shared/quote-merge';

const work = (t: string, q: number, o: Partial<MergeLine> = {}): MergeLine => ({ t, typ: 'arbete', q, u: 'h', p: 600, rot: true, ...o });
const material = (t: string, q: number, p = 60): MergeLine => ({ t: `${t} · material`, typ: 'material', q, u: 'st', p, rot: false });
const travel = (p = 400): MergeLine => ({ t: 'Framkörning', typ: 'resa', q: 1, u: 'st', p, rot: false });
const unpriced = (t: string, q: number, p = 0): MergeLine => ({ t: `${t} (Ej i prislista)`, typ: 'arbete', q, u: 'st', p, rot: false });
const names = (lines: MergeLine[]) => lines.map(l => l.t);

describe('quoteKeepEditsChannels / quoteKeepEditsOn', () => {
  it('reads a channel list like PRICE_GAP_BOX', () => {
    expect([...quoteKeepEditsChannels('email')]).toEqual(['email']);
    expect([...quoteKeepEditsChannels(' Email , WHATSAPP ')].sort()).toEqual(['email', 'whatsapp']);
    expect([...quoteKeepEditsChannels('email,sms,form')]).toEqual(['email']);
    for (const off of [undefined, null, '', '1', 'true', 'wa', 'all']) expect(quoteKeepEditsChannels(off).size).toBe(0);
  });
  it('covers a thread only when its channel is listed; "wa" is whatsapp', () => {
    expect(quoteKeepEditsOn(quoteKeepEditsChannels('email'), 'wa')).toBe(false);
    expect(quoteKeepEditsOn(quoteKeepEditsChannels('email'), 'email')).toBe(true);
    expect(quoteKeepEditsOn(quoteKeepEditsChannels('whatsapp'), 'wa')).toBe(true);
    expect(quoteKeepEditsOn(quoteKeepEditsChannels('whatsapp'), 'email')).toBe(false);
    for (const channel of ['sms', 'form', 'samtal', 'whatsapp', '', null, undefined]) expect(quoteKeepEditsOn(quoteKeepEditsChannels('email,whatsapp'), channel)).toBe(false);
  });
});

describe('mergeQuoteLines', () => {
  it('a) an unchanged line follows the AI in the same place, and is dropped when the AI no longer lists it', () => {
    const ai = [work('Byte av uttag', 2), material('Byte av uttag', 4), work('Dimmer', 0.5), travel()];
    const fresh = [work('Byte av uttag', 3), material('Byte av uttag', 6), travel(450)];
    expect(mergeQuoteLines(ai, ai, fresh)).toMatchObject({ lines: fresh, notes: [] });
  });
  it('a) an unchanged "X (Ej i prislista)" is replaced in the same place by X and X · material', () => {
    const ai = [unpriced('Golvvärme', 12), work('Dimmer', 0.5), travel()];
    const fresh = [work('Dimmer', 0.5), work('Golvvärme', 6), material('Golvvärme', 12, 300), travel()];
    const merged = mergeQuoteLines(ai, ai, fresh);
    expect(names(merged.lines)).toEqual(['Golvvärme', 'Golvvärme · material', 'Dimmer', 'Framkörning']);
    expect(merged.notes).toEqual([]);
  });
  it('b) a line edited by hand is kept; a note is added only when the AI\'s quantity moved', () => {
    const ai = [work('Byte av uttag', 2), material('Byte av uttag', 4), travel()];
    const current = [work('Byte av uttag', 2, { p: 750 }), material('Byte av uttag', 5), travel()];
    const still = mergeQuoteLines(current, ai, [work('Byte av uttag', 2), material('Byte av uttag', 4), travel()]);
    expect(still).toMatchObject({ lines: current, notes: [] });
    const moved = mergeQuoteLines(current, ai, [work('Byte av uttag', 3.5), material('Byte av uttag', 6), travel()]);
    expect(moved.lines).toEqual(current);
    expect(moved.notes).toEqual(['AI föreslår 3,5 h för Byte av uttag. Kontrollera.', 'AI föreslår 6 st för Byte av uttag · material. Kontrollera.']);
  });
  it('b) every field counts as a hand edit: q, p, rot, u and opt', () => {
    const ai = [work('Dimmer', 1)];
    for (const edit of [{ q: 2 }, { p: 1 }, { rot: false }, { u: 'st' }, { opt: true }] as Partial<MergeLine>[]) {
      const current = [work('Dimmer', 1, edit)];
      expect(mergeQuoteLines(current, ai, [work('Dimmer', 1)]).lines).toEqual(current);
    }
  });
  it('b) a hand-priced line survives when the AI drops it', () => {
    const current = [unpriced('Golvvärme', 12, 900), travel()];
    expect(mergeQuoteLines(current, [unpriced('Golvvärme', 12), travel()], [travel()])).toMatchObject({ lines: current, notes: [], conflicts: [], kept: [] });
  });
  describe('a hand-priced "X (Ej i prislista)" when the price list later gets X', () => {
    const hand = unpriced('Golvvärme', 12, 900);
    const current = [hand, work('Dimmer', 0.5), travel()];
    const ai = [unpriced('Golvvärme', 12), work('Dimmer', 0.5), travel()];
    const list = [work('Golvvärme', 6), material('Golvvärme', 12, 300)];
    const fresh = [...list, work('Dimmer', 0.5), travel()];

    it('without a choice: the hand line stays alone and the conflict is reported, with no note', () => {
      const merged = mergeQuoteLines(current, ai, fresh);
      expect(merged.lines).toEqual(current);
      expect(merged.notes).toEqual([]);
      expect(merged.conflicts).toEqual([{ name: 'Golvvärme', hand, list }]);
      expect(merged.kept).toEqual([]);
    });
    it('choice "hand": the hand line stays alone, nothing waits, and it is reported as kept', () => {
      const merged = mergeQuoteLines(current, ai, fresh, { golvvärme: 'hand' });
      expect(merged.lines).toEqual(current);
      expect(merged).toMatchObject({ notes: [], conflicts: [], kept: [{ name: 'Golvvärme', hand, list }] });
    });
    it('choice "list": the price list\'s lines replace the hand line in the same place', () => {
      const merged = mergeQuoteLines(current, ai, fresh, { golvvärme: 'list' });
      expect(merged.lines).toEqual([...list, work('Dimmer', 0.5), travel()]);
      expect(merged).toMatchObject({ notes: [], conflicts: [], kept: [] });
    });
    it('the choice holds on later runs, when the AI\'s previous lines already name the price list\'s X', () => {
      // lastAi is now the AI's own previous run (X from the price list); the hand line is "not in lastAi".
      const kept = mergeQuoteLines(current, fresh, fresh, { golvvärme: 'hand' });
      expect(kept.lines).toEqual(current);
      expect(kept).toMatchObject({ notes: [], conflicts: [], kept: [{ name: 'Golvvärme' }] });
      const undecided = mergeQuoteLines(current, fresh, fresh);
      expect(undecided.lines).toEqual(current);
      expect(undecided).toMatchObject({ notes: [], conflicts: [{ name: 'Golvvärme' }] });
      // After "list" the lines are ordinary AI lines and follow the AI.
      const after = mergeQuoteLines([...list, work('Dimmer', 0.5), travel()], fresh, [work('Golvvärme', 8), material('Golvvärme', 16, 300), work('Dimmer', 0.5), travel()], { golvvärme: 'list' });
      expect(after.lines.map(l => `${l.t}: ${l.q}`)).toEqual(['Golvvärme: 8', 'Golvvärme · material: 16', 'Dimmer: 0.5', 'Framkörning: 1']);
    });
    it('a line still at 0 kr is not a price set by hand: the price list replaces it without asking', () => {
      const zero = unpriced('Golvvärme', 20);
      const merged = mergeQuoteLines([zero, travel()], [unpriced('Golvvärme', 12), travel()], [...list, travel()]);
      expect(merged.lines).toEqual([...list, travel()]);
      expect(merged.conflicts).toEqual([]);
    });
    it('a choice for another item changes nothing', () => {
      expect(mergeQuoteLines(current, ai, fresh, { dimmer: 'list' }).conflicts).toHaveLength(1);
    });
  });
  it('c) a line added by hand is kept in its place, and the AI proposing it later does not add it twice', () => {
    const ai = [work('Byte av uttag', 2), travel()];
    const current = [work('Rivning', 3, { p: 500 }), work('Byte av uttag', 2), travel()];
    const merged = mergeQuoteLines(current, ai, [work('Byte av uttag', 3), work('Rivning', 1), travel()]);
    expect(merged.lines).toEqual([work('Rivning', 3, { p: 500 }), work('Byte av uttag', 3), travel()]);
    expect(merged.notes).toEqual([]);
  });
  it('a line removed by hand stays removed, with a note when the AI proposes it again', () => {
    const ai = [work('Byte av uttag', 2), work('Dimmer', 0.5), material('Dimmer', 1, 300), travel()];
    const current = [work('Byte av uttag', 2), travel()];
    const again = mergeQuoteLines(current, ai, [work('Byte av uttag', 2), work('Dimmer', 0.5), material('Dimmer', 1, 300), travel()]);
    expect(names(again.lines)).toEqual(['Byte av uttag', 'Framkörning']);
    expect(again.notes).toEqual(['Dimmer togs bort för hand men AI föreslår den igen. Kontrollera.', 'Dimmer · material togs bort för hand men AI föreslår den igen. Kontrollera.']);
    expect(mergeQuoteLines(current, ai, [work('Byte av uttag', 2), travel()])).toMatchObject({ lines: current, notes: [] });
  });
  it('a new AI line lands before Framkörning, or last when there is no travel line', () => {
    const ai = [work('Byte av uttag', 2), travel()];
    const fresh = [work('Dimmer', 0.5), work('Byte av uttag', 2), material('Dimmer', 1, 300), travel()];
    expect(names(mergeQuoteLines(ai, ai, fresh).lines)).toEqual(['Byte av uttag', 'Dimmer', 'Dimmer · material', 'Framkörning']);
    const bare = [work('Byte av uttag', 2)];
    expect(names(mergeQuoteLines(bare, bare, [work('Dimmer', 0.5), work('Byte av uttag', 2)]).lines)).toEqual(['Byte av uttag', 'Dimmer']);
  });
  it('keeps the current order, not the AI\'s', () => {
    const ai = [work('A', 1), work('B', 1), work('C', 1), travel()];
    const current = [work('C', 1), work('A', 1), work('B', 1), travel()];
    expect(names(mergeQuoteLines(current, ai, [work('A', 2), work('B', 2), work('C', 2), travel()]).lines)).toEqual(['C', 'A', 'B', 'Framkörning']);
  });
  it('matches by type and name, trimmed and lower case; the same name with another type is another line', () => {
    const ai = [work('Byte av uttag', 2)];
    expect(mergeQuoteLines([work('  byte AV uttag ', 2)], ai, [work('Byte av uttag', 3)]).lines).toEqual([work('Byte av uttag', 3)]);
    const other = { ...work('Byte av uttag', 4), typ: 'material' };
    expect(mergeQuoteLines(ai, ai, [work('Byte av uttag', 2), other]).lines).toEqual([work('Byte av uttag', 2), other]);
  });
  it('two lines with the same name are matched first with first', () => {
    const ai = [work('Dimmer', 1), work('Dimmer', 2)];
    const current = [work('Dimmer', 1), work('Dimmer', 2, { p: 700 })];
    expect(mergeQuoteLines(current, ai, [work('Dimmer', 3), work('Dimmer', 2)]).lines).toEqual([work('Dimmer', 3), work('Dimmer', 2, { p: 700 })]);
  });
  it('falls back to the AI\'s lines without a current version or without an AI version', () => {
    const fresh = [work('Byte av uttag', 3), travel()];
    const current = [work('Byte av uttag', 2, { p: 750 })];
    expect(mergeQuoteLines(null, current, fresh)).toMatchObject({ lines: fresh, notes: [] });
    expect(mergeQuoteLines(undefined, undefined, fresh)).toMatchObject({ lines: fresh, notes: [] });
    expect(mergeQuoteLines(current, null, fresh)).toMatchObject({ lines: fresh, notes: [] });
  });
  it('does not change its inputs', () => {
    const ai = [work('Byte av uttag', 2), travel()], current = [work('Byte av uttag', 2), travel()], fresh = [work('Dimmer', 1), work('Byte av uttag', 3), travel()];
    const copies = structuredClone([ai, current, fresh]);
    mergeQuoteLines(current, ai, fresh);
    expect([ai, current, fresh]).toEqual(copies);
  });
});

describe('what interpret-request keeps between runs', () => {
  const hand = unpriced('Golvvärme', 1, 900);
  const list = [work('Golvvärme', 2, { p: 500 }), material('Golvvärme', 1, 250)];

  it('reads the AI\'s own lines, and nothing from a missing or malformed value', () => {
    expect(aiQuoteLines({ quote_ai_lines: list })).toEqual(list);
    expect(aiQuoteLines({ quote_ai_lines: [] })).toEqual([]);
    for (const bad of [null, undefined, {}, { quote_ai_lines: 'x' }, { quote_ai_lines: [{ q: 1 }] }, { quote_ai_lines: [null] }, []]) expect(aiQuoteLines(bad)).toBeNull();
  });
  it('reads conflicts, kept items and choices defensively', () => {
    const interpretation = { price_conflicts: [{ name: ' Golvvärme ', hand, list }, { name: 'golvvärme', hand, list }, { name: 'X', hand, list: [] }, { name: '', hand, list }, 'x'],
      price_kept: [{ name: 'Dimmer', hand, list }], price_choices: { ' Golvvärme ': 'hand', dimmer: 'list', x: 'other', '': 'hand' } };
    expect(priceConflicts(interpretation)).toEqual([{ name: 'Golvvärme', hand, list }]);
    expect(priceKept(interpretation)).toEqual([{ name: 'Dimmer', hand, list }]);
    expect(priceChoices(interpretation)).toEqual({ golvvärme: 'hand', dimmer: 'list' });
    for (const none of [null, undefined, 'x', [], {}]) { expect(priceConflicts(none)).toEqual([]); expect(priceKept(none)).toEqual([]); expect(priceChoices(none)).toEqual({}); }
  });
  it('accepts a person\'s choice only for an item the conversation holds a choice for', () => {
    expect(parsePriceChoice({ name: ' GOLVVÄRME ', use: 'list' }, ['Golvvärme'])).toEqual({ golvvärme: 'list' });
    expect(parsePriceChoice([{ name: 'Golvvärme', use: 'hand' }, { name: 'Dimmer', use: 'list' }], ['Golvvärme', 'Dimmer'])).toEqual({ golvvärme: 'hand', dimmer: 'list' });
    for (const bad of [null, 'x', [], {}, { name: 'Golvvärme' }, { name: 'Golvvärme', use: 'both' }, { name: 'Annat', use: 'list' }, { name: '', use: 'list' },
      [{ name: 'Golvvärme', use: 'list' }, { name: 'Annat', use: 'list' }]]) expect(parsePriceChoice(bad, ['Golvvärme'])).toBeNull();
    expect(parsePriceChoice({ name: 'Golvvärme', use: 'list' }, [])).toBeNull();
  });
  it('writes and reads the draft warnings', () => {
    expect(priceChoiceWarnings([{ name: 'Golvvärme' }, { name: 'Dimmer' }])).toEqual(['Välj pris: Golvvärme', 'Välj pris: Dimmer']);
    expect(priceChoiceNames(['Välj pris: Golvvärme', 'Kontrollera adressen', 'Pris saknas: Dimmer', 'Välj pris: Golvvärme', 'Välj pris: '])).toEqual(['Golvvärme']);
    expect(priceChoiceNames(undefined)).toEqual([]);
  });
  it('counts both prices excl. VAT as the quote does, and words them', () => {
    const sums = priceChoiceSums({ name: 'Golvvärme', hand, list });
    expect(sums).toEqual({ name: 'Golvvärme', hand: { quantity: 1, unit: 'st', price: 900, sum: 900 }, list: { hours: 2, rate: 500, material: 250, sum: 1250 } });
    expect(handPriceText(sums)).toBe('1 st x 900 kr');
    expect(listPriceText(sums)).toBe('2 tim x 500 kr + material 250 kr');
    expect(priceSum(sums.list.sum)).toBe('1 250 kr');
    expect(listPriceText(priceChoiceSums({ name: 'A', hand, list: [list[0]!] }))).toBe('2 tim x 500 kr');
  });
});


describe('changed hours ask "Välj pris" (QUOTE_EDIT_CHOICE, plan item 28)', () => {
  const ai = [{ t: 'Dra ny el till kök', typ: 'arbete', q: 4, u: 'h', p: 650, rot: true }, { t: 'Resa', typ: 'resa', q: 1, u: 'st', p: 400 }];
  const hand = { ...ai[0]!, q: 6 };
  const current = [hand, ai[1]!];
  const fresh = [{ ...ai[0]!, q: 5 }, ai[1]!];

  it('without the option a line with changed hours is kept with a note, as today', () => {
    const out = mergeQuoteLines(current, ai, fresh);
    expect(out.lines[0]).toEqual(hand);
    expect(out.conflicts).toEqual([]);
    expect(out.notes).toHaveLength(1);
  });

  it('with the option the person chooses between their hours and the price list\'s line', () => {
    const out = mergeQuoteLines(current, ai, fresh, {}, { editedChoice: true });
    expect(out.lines[0]).toEqual(hand);
    expect(out.conflicts).toEqual([{ name: 'Dra ny el till kök', hand, list: [fresh[0]] }]);
    expect(priceChoiceWarnings(out.conflicts)).toEqual(['Välj pris: Dra ny el till kök']);
    const sums = priceChoiceSums(out.conflicts[0]!);
    expect(handPriceText(sums)).toBe('6 h x 650 kr');
    expect(listPriceText(sums)).toBe('5 tim x 650 kr');
  });

  it('asks also when the AI proposes the same line as before', () => {
    expect(mergeQuoteLines(current, ai, ai, {}, { editedChoice: true }).conflicts).toHaveLength(1);
  });

  it('follows the choice: the price list replaces the line, the own hours stay without asking again', () => {
    const list = mergeQuoteLines(current, ai, fresh, { 'dra ny el till kök': 'list' }, { editedChoice: true });
    expect(list.lines[0]).toEqual(fresh[0]);
    expect(list.conflicts).toEqual([]);
    const own = mergeQuoteLines(current, ai, fresh, { 'dra ny el till kök': 'hand' }, { editedChoice: true });
    expect(own.lines[0]).toEqual(hand);
    expect(own.conflicts).toEqual([]);
    expect(own.kept).toHaveLength(1);
  });

  it('does not ask when the AI\'s new line is what the person set, or for an untouched line', () => {
    expect(mergeQuoteLines(current, ai, [hand, ai[1]!], {}, { editedChoice: true }).conflicts).toEqual([]);
    expect(mergeQuoteLines(ai, ai, fresh, {}, { editedChoice: true }).conflicts).toEqual([]);
  });
});
