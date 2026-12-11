// Quote keep edits (supabase/functions/_shared/quote-merge.ts, flag QUOTE_KEEP_EDITS): which channels it covers and how
// the AI's fresh lines are merged into the current quote version without losing what a person changed by hand.
import { describe, expect, it } from 'vitest';
import { mergeQuoteLines, quoteKeepEditsChannels, quoteKeepEditsOn, type MergeLine } from '../../supabase/functions/_shared/quote-merge';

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
    expect(mergeQuoteLines(ai, ai, fresh)).toEqual({ lines: fresh, notes: [] });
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
    expect(still).toEqual({ lines: current, notes: [] });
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
    expect(mergeQuoteLines(current, [unpriced('Golvvärme', 12), travel()], [travel()])).toEqual({ lines: current, notes: [] });
  });
  it('b) a hand-priced "X (Ej i prislista)" stays alone when the price list later gets X, and the person is told', () => {
    const current = [unpriced('Golvvärme', 12, 900), work('Dimmer', 0.5), travel()];
    const ai = [unpriced('Golvvärme', 12), work('Dimmer', 0.5), travel()];
    const merged = mergeQuoteLines(current, ai, [work('Golvvärme', 6), material('Golvvärme', 12, 300), work('Dimmer', 0.5), travel()]);
    expect(merged.lines).toEqual(current);
    expect(merged.notes).toEqual(['Golvvärme finns nu i prislistan men har ett pris satt för hand. Kontrollera.']);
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
    expect(mergeQuoteLines(current, ai, [work('Byte av uttag', 2), travel()])).toEqual({ lines: current, notes: [] });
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
    expect(mergeQuoteLines(null, current, fresh)).toEqual({ lines: fresh, notes: [] });
    expect(mergeQuoteLines(undefined, undefined, fresh)).toEqual({ lines: fresh, notes: [] });
    expect(mergeQuoteLines(current, null, fresh)).toEqual({ lines: fresh, notes: [] });
  });
  it('does not change its inputs', () => {
    const ai = [work('Byte av uttag', 2), travel()], current = [work('Byte av uttag', 2), travel()], fresh = [work('Dimmer', 1), work('Byte av uttag', 3), travel()];
    const copies = structuredClone([ai, current, fresh]);
    mergeQuoteLines(current, ai, fresh);
    expect([ai, current, fresh]).toEqual(copies);
  });
});
