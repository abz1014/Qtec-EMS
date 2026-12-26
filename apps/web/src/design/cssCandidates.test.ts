import { describe, expect, it } from 'vitest';

const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/**
 * Tailwind reads the source files as text: `[-:x]` anywhere in one (a regex class, say) becomes a CSS rule
 * `-: x`, which the build warns about.
 */
describe('source text Tailwind would turn into broken CSS', () => {
  it('has no bracket that reads as a property named "-"', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    const found = Object.entries(sources).filter(([, text]) => /\[-:[^\]\s]+\]/.test(text));
    expect(found.map(([file]) => file)).toEqual([]);
  });
});
