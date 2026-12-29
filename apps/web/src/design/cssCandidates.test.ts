import { describe, expect, it } from 'vitest';

// the same files as `content` in tailwind.config.ts: tests are read too
const sources = import.meta.glob(['../**/*.{ts,tsx}', './**/*.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/**
 * Tailwind reads the source files as text: a bracket that starts with a hyphen and a colon (a regex class, say),
 * in code or in a comment, becomes a CSS rule for a property named "-", which the build warns about.
 */
describe('source text Tailwind would turn into broken CSS', () => {
  it('has no bracket that reads as a property named "-"', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    const found = Object.entries(sources).filter(([, text]) => /\[-:[^\]\s]+\]/.test(text));
    expect(found.map(([file]) => file)).toEqual([]);
  });
});
