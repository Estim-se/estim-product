import { describe, expect, it } from 'vitest';
import { hasUnsavedChanges, matchMoments, SAVED_MESSAGE, saveBarState, saveBarVisible, UNSAVED_MESSAGE } from '@/lib/settings-v2';

const moments = [
  { id: 'a', name: 'Byte till jordat uttag', unit: 'st', role: 'elektriker' },
  { id: 'b', name: 'Installation spotlight', unit: 'st', role: 'elektriker' },
  { id: 'c', name: 'Dragning kabel', unit: 'm', role: 'montör' },
];

describe('searchable arbetsmoment list', () => {
  it('shows every moment with an empty query', () => expect(matchMoments(moments, '  ')).toEqual([0, 1, 2]));
  it('matches name case-insensitively', () => expect(matchMoments(moments, 'SPOT')).toEqual([1]));
  it('requires every word to match', () => expect(matchMoments(moments, 'jordat st')).toEqual([0]));
  it('matches unit and role', () => { expect(matchMoments(moments, 'montör')).toEqual([2]); expect(matchMoments(moments, 'm')).toContain(2); });
  it('returns nothing when no moment matches', () => expect(matchMoments(moments, 'dimmer')).toEqual([]));
});

describe('save bar visibility', () => {
  const key = (m: { id?: string; name: string }) => m.name;
  const snapshot = { name: 'Anna', values: JSON.stringify({ rate: 650 }), moments: new Map([['a', 'Uttag']]) };
  it('is clean when nothing changed', () => expect(hasUnsavedChanges(snapshot, { name: 'Anna', values: { rate: 650 }, moments: [{ id: 'a', name: 'Uttag' }] }, key)).toBe(false));
  it('is dirty after a price change', () => expect(hasUnsavedChanges(snapshot, { name: 'Anna', values: { rate: 720 }, moments: [{ id: 'a', name: 'Uttag' }] }, key)).toBe(true));
  it('is dirty after a name change', () => expect(hasUnsavedChanges(snapshot, { name: 'Bo', values: { rate: 650 }, moments: [] }, key)).toBe(true));
  it('is dirty after editing or adding a moment', () => {
    expect(hasUnsavedChanges(snapshot, { name: 'Anna', values: { rate: 650 }, moments: [{ id: 'a', name: 'Uttag 2' }] }, key)).toBe(true);
    expect(hasUnsavedChanges(snapshot, { name: 'Anna', values: { rate: 650 }, moments: [{ id: 'a', name: 'Uttag' }, { name: 'Nytt moment' }] }, key)).toBe(true);
  });
  it('new look: hidden until something changed', () => {
    const base = { sectionOwned: true, v2: true, busy: false, message: '' };
    expect(saveBarVisible({ ...base, dirty: false })).toBe(false);
    expect(saveBarVisible({ ...base, dirty: true })).toBe(true);
    expect(saveBarVisible({ ...base, dirty: false, message: 'Uppgifterna är sparade.' })).toBe(true);
  });
  it('old look: always shown on sections the form owns', () => expect(saveBarVisible({ sectionOwned: true, v2: false, dirty: false, busy: false, message: '' })).toBe(true));
  it('never shown on sections the form does not own', () => expect(saveBarVisible({ sectionOwned: false, v2: true, dirty: true, busy: false, message: '' })).toBe(false));
});

describe('save bar contents', () => {
  const base = { v2: true, dirty: false, busy: false, message: '' };
  it('after a save: the confirmation without a button', () => expect(saveBarState({ ...base, message: SAVED_MESSAGE })).toEqual({ text: SAVED_MESSAGE, showButton: false }));
  it('a change after saving: unsaved text and the button', () => expect(saveBarState({ ...base, dirty: true, message: SAVED_MESSAGE })).toEqual({ text: UNSAVED_MESSAGE, showButton: true }));
  it('a failed save keeps its message and the button', () => {
    const error = 'Kunde inte spara. Kontrollera uppgifterna och försök igen.';
    expect(saveBarState({ ...base, dirty: true, message: error })).toEqual({ text: error, showButton: true });
    expect(saveBarState({ ...base, message: error })).toEqual({ text: error, showButton: true });
  });
  it('old look: the button always shows', () => expect(saveBarState({ ...base, v2: false, message: SAVED_MESSAGE })).toEqual({ text: SAVED_MESSAGE, showButton: true }));
});
