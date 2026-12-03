import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { ThemeProvider, initialTheme, useTheme } from './theme';

function media(dark: boolean) {
  vi.stubGlobal('matchMedia', () => ({ matches: dark }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('initialTheme', () => {
  it('defaults to light', () => {
    media(false);
    expect(initialTheme()).toBe('light');
  });
  it('ignores OS dark preference when nothing is stored', () => {
    media(true);
    expect(initialTheme()).toBe('light');
  });
  it('stored dark wins', () => {
    media(false);
    localStorage.setItem('qtech-theme', 'dark');
    expect(initialTheme()).toBe('dark');
  });
  it('toggle persists the explicit choice', () => {
    media(true);
    const { result } = renderHook(() => useTheme(), { wrapper: ThemeProvider });
    expect(result.current.theme).toBe('light');
    act(() => result.current.toggle());
    expect(result.current.theme).toBe('dark');
    expect(localStorage.getItem('qtech-theme')).toBe('dark');
    expect(initialTheme()).toBe('dark');
  });
  it('stored choice beats system preference', () => {
    media(true);
    localStorage.setItem('qtech-theme', 'light');
    expect(initialTheme()).toBe('light');
  });
  it('survives unavailable storage', () => {
    media(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(initialTheme()).toBe('light');
    vi.restoreAllMocks();
  });
});
