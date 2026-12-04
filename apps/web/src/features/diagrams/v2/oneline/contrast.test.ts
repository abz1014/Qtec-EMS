// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('one-line contrast', () => {
  it('offline kW text is #6b7480 (4.5:1 on white)', () => {
    const css = readFileSync(new URL('./oneline.css', import.meta.url), 'utf8');
    expect(/\.dg-kw\.off\s*\{[^}]*fill:\s*#6b7480/.test(css)).toBe(true);
    expect(css).not.toContain('#8a929c');
  });
});
