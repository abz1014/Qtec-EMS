import { describe, expect, it } from 'vitest';
import { RELEASES, loadReleases, parseRelease } from './releases';

const NOTE = `---
version: 0.4
name: Reports and saved runs
date: 2026-12-10
tag: Preview
short: Reports
---
- First change.
- Second change with "quotes" and a colon: kept.

Not a list line.
* Third change, star bullet.
`;

describe('release notes loader', () => {
  it('reads front matter and the list items', () => {
    const r = parseRelease(NOTE)!;
    expect(r.id).toBe('r-0-4');
    expect(r.ver).toBe('v0.4');
    expect(r.name).toBe('Reports and saved runs');
    expect(r.date).toBe('10 Dec 2026');
    expect(r.tag).toBe('Preview');
    expect(r.menu).toBe('Release 0.4 - Reports');
    expect(r.items).toEqual([
      'First change.',
      'Second change with "quotes" and a colon: kept.',
      'Third change, star bullet.',
    ]);
  });

  it('skips files that are not release notes', () => {
    expect(parseRelease('# just markdown')).toBeNull();
    expect(parseRelease('---\nversion: 1\n---\n- x')).toBeNull();
    expect(parseRelease('---\nversion: 1\nname: A\ndate: 12 Dec\n---\n- x')).toBeNull();
  });

  it('lists latest first, and numeric versions beat text order', () => {
    const mk = (v: string, d: string) => `---\nversion: ${v}\nname: n${v}\ndate: ${d}\n---\n- i`;
    const list = loadReleases({
      a: mk('0.9', '2026-01-01'),
      b: mk('0.10', '2026-01-01'),
      c: mk('0.2', '2026-02-01'),
      d: 'garbage',
    });
    expect(list.map((r) => r.ver)).toEqual(['v0.2', 'v0.10', 'v0.9']);
  });

  it('ships the build-time notes of src/content/releases, latest first', () => {
    expect(RELEASES.map((r) => r.ver)).toEqual(['v0.3', 'v0.2', 'v0.1']);
    expect(RELEASES[0]!.items.length).toBeGreaterThan(3);
    expect(RELEASES.every((r) => r.date.length === 11)).toBe(true);
  });
});
