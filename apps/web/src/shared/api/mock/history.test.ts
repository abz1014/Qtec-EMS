import { describe, expect, it } from 'vitest';
import { events } from './history';

describe('mock events', () => {
  it('are strictly newest first across the whole list and across pages', () => {
    const first = events(new URLSearchParams({ limit: '100' }));
    const second = events(new URLSearchParams({ limit: '100', cursor: first.nextCursor ?? '' }));
    const times = [...first.items, ...second.items].map((e) => Date.parse(e.time));
    expect(times.length).toBeGreaterThan(100);
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeLessThan(times[i - 1]!);
  });
});
