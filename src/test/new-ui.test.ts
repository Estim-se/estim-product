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
  it('accepts preview, on and default', () => {
    expect(newUiMode('preview')).toBe('preview');
    expect(newUiMode('on')).toBe('on');
    expect(newUiMode('default')).toBe('default');
  });
});

describe('newUiActive', () => {
  it('is never active while off, even after opting in', () => {
    expect(newUiActive('off', 'on')).toBe(false);
  });
  it('needs an opt-in in preview', () => {
    expect(newUiActive('preview', null)).toBe(false);
    expect(newUiActive('preview', 'off')).toBe(false);
    expect(newUiActive('preview', 'on')).toBe(true);
  });
  it('is always active when on', () => {
    expect(newUiActive('on', 'off')).toBe(true);
  });
  it('uses v2 by default without a browser choice', () => {
    expect(newUiActive('default', null)).toBe(true);
  });
  it('respects an explicit old-layout choice in default mode', () => {
    expect(newUiActive('default', 'off')).toBe(false);
  });
  it('preserves existing v2 opt-ins in default mode', () => {
    expect(newUiActive('default', 'on')).toBe(true);
  });
});

describe('stored choice', () => {
  beforeEach(() => window.localStorage.clear());
  it('round-trips through localStorage', () => {
    expect(readNewUiChoice()).toBe(null);
    saveNewUiChoice(true);
    expect(window.localStorage.getItem(NEW_UI_STORAGE_KEY)).toBe('1');
    expect(readNewUiChoice()).toBe('on');
    saveNewUiChoice(false);
    expect(window.localStorage.getItem(NEW_UI_STORAGE_KEY)).toBe('0');
    expect(readNewUiChoice()).toBe('off');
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
  it('starts in v2 in default mode and switches both ways without a reload', () => {
    const { result } = renderHook(() => useNewUi('default'));
    expect(result.current).toBe(true);
    act(() => saveNewUiChoice(false));
    expect(result.current).toBe(false);
    act(() => saveNewUiChoice(true));
    expect(result.current).toBe(true);
  });
  it('keeps the old-layout choice after remounting in default mode', () => {
    saveNewUiChoice(false);
    const first = renderHook(() => useNewUi('default'));
    expect(first.result.current).toBe(false);
    first.unmount();
    const next = renderHook(() => useNewUi('default'));
    expect(next.result.current).toBe(false);
  });
  it('keeps existing v2 choices in default mode', () => {
    window.localStorage.setItem(NEW_UI_STORAGE_KEY, '1');
    const { result } = renderHook(() => useNewUi('default'));
    expect(result.current).toBe(true);
  });
});
