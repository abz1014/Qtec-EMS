import { MAX_HOUR_SPAN_MS } from '../history/dto';
import { hourChunks } from './cost.chunks';

const H = 3_600_000;
const D = 86_400_000;
const T0 = Date.parse('2026-01-01T00:00:00Z');

/** Hours the SQL returns for one window: from the hour holding s up to the last bucket starting before e. */
const hoursOf = (s: number, e: number) => {
  const out: number[] = [];
  for (let h = Math.floor(s / H) * H; h < e; h += H) out.push(h);
  return out;
};
const allHours = (cs: { s: number; e: number }[]) => cs.flatMap((c) => hoursOf(c.s, c.e));

describe('hourChunks', () => {
  it('one window when the span fits', () => {
    expect(hourChunks(T0, T0 + 10 * D)).toEqual([{ s: T0, e: T0 + 10 * D }]);
  });

  it('exactly 62 days on the hour is one window', () => {
    expect(hourChunks(T0, T0 + MAX_HOUR_SPAN_MS)).toEqual([{ s: T0, e: T0 + MAX_HOUR_SPAN_MS }]);
  });

  it('62 days + 1 minute on the hour: second window is the last minute, cut on the hour', () => {
    const to = T0 + MAX_HOUR_SPAN_MS + 60_000;
    const cs = hourChunks(T0, to);
    expect(cs).toEqual([
      { s: T0, e: T0 + MAX_HOUR_SPAN_MS },
      { s: T0 + MAX_HOUR_SPAN_MS, e: to },
    ]);
  });

  it('start off the hour (10:30): the inner cut is on a whole hour, every window within 62 days', () => {
    const from = T0 + 10.5 * H;
    const cs = hourChunks(from, from + 100 * D);
    expect(cs).toHaveLength(2);
    expect(cs[0].e % H).toBe(0);
    expect(cs[1].s).toBe(cs[0].e);
    expect(cs[1].e).toBe(from + 100 * D);
    for (const c of cs) expect(c.e - c.s).toBeLessThanOrEqual(MAX_HOUR_SPAN_MS);
  });

  it('exactly 62 days starting off the hour is one window', () => {
    const from = T0 + 10.5 * H;
    expect(hourChunks(from, from + MAX_HOUR_SPAN_MS)).toEqual([
      { s: from, e: from + MAX_HOUR_SPAN_MS },
    ]);
  });

  it('62 days + 1 minute starting off the hour', () => {
    const from = T0 + 10.5 * H;
    const to = from + MAX_HOUR_SPAN_MS + 60_000;
    const cs = hourChunks(from, to);
    expect(cs).toHaveLength(2);
    expect(cs[0].e % H).toBe(0);
    expect(cs[1]).toEqual({ s: cs[0].e, e: to });
  });

  it.each([
    ['on the hour, 200 days', T0, 200 * D],
    ['10:30, 200 days', T0 + 10.5 * H, 200 * D],
    ['10:30, 100 days', T0 + 10.5 * H, 100 * D],
    ['10:30, 62 days + 1 minute', T0 + 10.5 * H, MAX_HOUR_SPAN_MS + 60_000],
    ['10:30, end 10:45, 130 days', T0 + 10.5 * H, 130 * D + 15 * 60_000],
    ['10:07:13, 124 days', T0 + 10 * H + 433_000, 124 * D],
  ])('tiles once, in order, no gap: %s', (_n, from, span) => {
    const to = from + span;
    const cs = hourChunks(from, to);
    expect(cs[0].s).toBe(from);
    expect(cs[cs.length - 1].e).toBe(to);
    cs.forEach((c, i) => {
      expect(c.e).toBeGreaterThan(c.s);
      expect(c.e - c.s).toBeLessThanOrEqual(MAX_HOUR_SPAN_MS);
      if (i > 0) {
        expect(c.s).toBe(cs[i - 1].e);
        expect(c.s % H).toBe(0);
      }
    });
    // the hours the SQL returns are exactly those of one single query, each once
    expect(allHours(cs)).toEqual(hoursOf(from, to));
  });

  it('empty window gives no chunks', () => {
    expect(hourChunks(T0, T0)).toEqual([]);
  });
});
