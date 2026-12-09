import { mergeParts, splitRange, windowMinutes, type PartRow } from './alarm-rules.preview';

const edge = (device: string, level: string, a: number, b: number): PartRow => ({
  device_id: device,
  level,
  a,
  b,
  interior: 0,
});
const whole = (device: string, n: number): PartRow => ({
  device_id: device,
  level: null,
  a: null,
  b: null,
  interior: n,
});

describe('rule preview helpers', () => {
  it('maps a window to the whole minutes of 1-minute buckets at or after from and before to', () => {
    const t = (iso: string) => new Date(iso);
    expect(windowMinutes(t('2025-03-10T00:00:00Z'), t('2025-03-10T00:03:00Z'))).toEqual({
      lo: t('2025-03-10T00:00:00Z').getTime() / 60_000,
      hi: t('2025-03-10T00:03:00Z').getTime() / 60_000 - 1,
    });
    // a window that starts and ends inside a minute leaves both partial minutes out at the front, in at the back
    const w = windowMinutes(t('2025-03-10T00:00:30Z'), t('2025-03-10T00:02:30Z'));
    expect(w.hi - w.lo + 1).toBe(2); // buckets 00:01 and 00:02
  });

  it('splits a range into contiguous near equal parts', () => {
    expect(splitRange({ lo: 0, hi: 9 }, 3)).toEqual([
      { lo: 0, hi: 3 },
      { lo: 4, hi: 7 },
      { lo: 8, hi: 9 },
    ]);
    expect(splitRange({ lo: 5, hi: 5 }, 3)).toEqual([{ lo: 5, hi: 5 }]);
    expect(splitRange({ lo: 5, hi: 4 }, 3)).toEqual([]);
    expect(splitRange({ lo: 0, hi: 9 }, 1)).toEqual([{ lo: 0, hi: 9 }]);
  });

  it('adds the runs inside the parts and joins a run that crosses a border', () => {
    // part 1 ends at minute 3, part 2 starts at 4: a run 2..5 is one run, 8..8 stands alone
    const m = mergeParts(
      [
        [whole('d1', 2), edge('d1', 'hi', 2, 3)],
        [edge('d1', 'hi', 4, 5), whole('d1', 1)],
      ],
      0,
    );
    expect(m.get('d1')).toBe(2 + 1 + 1);
    const split = mergeParts([[edge('d1', 'hi', 2, 3)], [edge('d1', 'hi', 4, 5)]], 0);
    expect(split.get('d1')).toBe(1);
  });

  it('judges a run that crosses a border by its whole length', () => {
    const halves = [[edge('d1', 'hi', 2, 3)], [edge('d1', 'hi', 4, 5)]]; // 2 + 2 minutes
    expect(mergeParts(halves, 240).get('d1')).toBe(1); // 4 minutes >= 240 s
    expect(mergeParts(halves, 241).get('d1')).toBeUndefined(); // 4 minutes < 241 s
    // a short edge run on its own is judged too
    expect(mergeParts([[edge('d1', 'hi', 0, 0)]], 60).get('d1')).toBe(1);
    expect(mergeParts([[edge('d1', 'hi', 0, 0)]], 61).get('d1')).toBeUndefined();
  });

  it('keeps meters and levels apart and does not join runs with a gap between them', () => {
    const m = mergeParts(
      [
        [edge('d1', 'hi', 2, 3), edge('d1', 'lo', 3, 3), edge('d2', 'hi', 3, 3)],
        [edge('d1', 'hi', 5, 6), edge('d1', 'lo', 4, 4)],
      ],
      0,
    );
    // d1 hi: 2..3 and 5..6 (minute 4 between them is not violating) are two runs; d1 lo: 3 and 4 are one; d2: one
    expect(m.get('d1')).toBe(3);
    expect(m.get('d2')).toBe(1);
  });
});
