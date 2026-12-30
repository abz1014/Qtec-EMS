import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OneLineEntry } from './OneLineEntry';

const HOUR = 3_600_000;
const T = Date.parse('2026-12-29T08:59:50Z');

/** The end of the running shift as a function of `now`, and every `now` the page has asked with. */
const shift = vi.hoisted(() => ({
  endAt: (_now: number): number => 0,
  asked: [] as number[],
}));
// the printed line asks for the site by itself; it is tested in oneline/PrintLine.test.tsx
vi.mock('./oneline/PrintLine', () => ({ PrintLine: () => null }));
vi.mock('@/shared/api/shiftEnergy', () => ({
  useShiftEnergy: (now: number) => {
    if (shift.asked.at(-1) !== now) shift.asked.push(now);
    return {
      shift: { name: 'A', start: 0, end: shift.endAt(now) },
      byDevice: new Map(),
      state: 'ready',
    };
  },
}));
vi.mock('./oneline/useOneLineData', () => ({
  useOneLineData: () => ({
    model: null,
    live: new Map(),
    badges: new Map(),
    shelved: new Map(),
    names: new Map(),
    loading: true,
  }),
}));

const page = () =>
  render(
    <MemoryRouter>
      <OneLineEntry />
    </MemoryRouter>,
  );
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('OneLineEntry at the change of shift', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T);
    shift.asked.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('moves "now" when the running shift ends, not only at the next 30 s tick', () => {
    const end = T + 10_000;
    shift.endAt = (now) => (now < end ? end : end + 8 * HOUR);
    page();
    wait(9_999);
    expect(shift.asked).toEqual([T]);
    wait(100);
    expect(shift.asked).toHaveLength(2);
    expect(shift.asked[1]).toBeGreaterThanOrEqual(end);
    // the 30 s tick stays
    wait(20_000);
    expect(shift.asked.at(-1)).toBe(T + 30_000);
  });

  it('moves once for an end that is already past', () => {
    shift.endAt = () => T - HOUR;
    page();
    wait(29_000);
    expect(shift.asked).toHaveLength(2);
  });

  it('leaves an end too far for a timer to the 30 s tick', () => {
    shift.endAt = () => T + 2 ** 40;
    page();
    wait(29_000);
    expect(shift.asked).toEqual([T]);
  });

  it('leaves no timer behind', () => {
    shift.endAt = () => T + 10_000;
    page().unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sets the timer again when it fires before the end by this PC’s clock', () => {
    const end = T + 10_000;
    shift.endAt = (now) => (now < end ? end : end + 8 * HOUR);
    page();
    // the clock is set back 5 s after the timer was set: it now fires 5 s early
    vi.setSystemTime(T - 5_000);
    wait(14_999);
    expect(Date.now()).toBeLessThan(end);
    expect(shift.asked.at(-1)).toBeLessThan(end);
    // the end has passed by the clock: not only at the next 30 s tick
    wait(100);
    expect(shift.asked.at(-1)).toBeGreaterThanOrEqual(end);
    // once when it fired early is not asked: "now" moved only after the end
    expect(shift.asked).toHaveLength(2);
  });

  it('leaves no timer behind after it was set again', () => {
    shift.endAt = () => T + 10_000;
    const view = page();
    vi.setSystemTime(T - 5_000);
    wait(10_100);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
