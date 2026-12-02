import { describe, expect, it, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { newUiMode, newUiActive, readNewUiChoice, saveNewUiChoice, useNewUi, NEW_UI_STORAGE_KEY } from '@/lib/new-ui';

describe('newUiMode', () => {
  it('is off by default and for unknown values', () => {
    expect(newUiMode(undefined)).toBe('off');
    expect(newUiMode('')).toBe('off');
    expect(newUiMode('true')).toBe('off');
    expect(newUiMode('ON')).toBe('off');
  });
  it('accepts preview and on', () => {
    expect(newUiMode('preview')).toBe('preview');
    expect(newUiMode('on')).toBe('on');
  });
});

describe('newUiActive', () => {
  it('is never active while off, even after opting in', () => {
    expect(newUiActive('off', true)).toBe(false);
  });
  it('needs an opt-in in preview', () => {
    expect(newUiActive('preview', false)).toBe(false);
    expect(newUiActive('preview', true)).toBe(true);
  });
  it('is always active when on', () => {
    expect(newUiActive('on', false)).toBe(true);
  });
});

describe('stored choice', () => {
  beforeEach(() => window.localStorage.clear());
  it('round-trips through localStorage', () => {
    expect(readNewUiChoice()).toBe(false);
    saveNewUiChoice(true);
    expect(window.localStorage.getItem(NEW_UI_STORAGE_KEY)).toBe('1');
    expect(readNewUiChoice()).toBe(true);
    saveNewUiChoice(false);
    expect(readNewUiChoice()).toBe(false);
  });
});

describe('useNewUi', () => {
  beforeEach(() => window.localStorage.clear());
  it('stays off with the flag off even when a choice is stored', () => {
    window.localStorage.setItem(NEW_UI_STORAGE_KEY, '1');
    const { result } = renderHook(() => useNewUi(undefined));
    expect(result.current).toBe(false);
  });
  it('follows the stored choice in preview and reacts to changes', () => {
    window.localStorage.setItem(NEW_UI_STORAGE_KEY, '1');
    const { result } = renderHook(() => useNewUi('preview'));
    expect(result.current).toBe(true);
    act(() => saveNewUiChoice(false));
    expect(result.current).toBe(false);
  });
  it('is on for everyone when on', () => {
    const { result } = renderHook(() => useNewUi('on'));
    expect(result.current).toBe(true);
  });
});
