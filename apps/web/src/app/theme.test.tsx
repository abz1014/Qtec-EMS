import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialTheme } from './theme';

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
  it('follows system dark on first load', () => {
    media(true);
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
