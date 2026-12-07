import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { ThemeProvider, initialTheme } from './theme';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('light-only theme', () => {
  it('is light by default', () => {
    expect(initialTheme()).toBe('light');
  });
  it('ignores a stored dark choice and clears it', () => {
    localStorage.setItem('qtech-theme', 'dark');
    expect(initialTheme()).toBe('light');
    expect(localStorage.getItem('qtech-theme')).toBeNull();
  });
  it('provider forces data-theme=light despite a stored dark choice', () => {
    localStorage.setItem('qtech-theme', 'dark');
    document.documentElement.dataset.theme = 'dark';
    render(<ThemeProvider>x</ThemeProvider>);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('qtech-theme')).toBeNull();
  });
  it('survives unavailable storage', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(initialTheme()).toBe('light');
  });
});
