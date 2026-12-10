import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { ThemeProvider, initialTheme } from './theme';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

// Note: the static data-theme="light" attribute comes from index.html, not from ThemeProvider.
describe('light-only theme', () => {
  it('is light by default', () => {
    expect(initialTheme()).toBe('light');
  });
  it('ignores a stored dark choice and clears it', () => {
    localStorage.setItem('qtech-theme', 'dark');
    expect(initialTheme()).toBe('light');
    expect(localStorage.getItem('qtech-theme')).toBeNull();
  });
  it('provider clears the old stored choice and sets no data-theme', () => {
    localStorage.setItem('qtech-theme', 'dark');
    render(<ThemeProvider>x</ThemeProvider>);
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem('qtech-theme')).toBeNull();
  });
  it('survives unavailable storage', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(initialTheme()).toBe('light');
  });
});
