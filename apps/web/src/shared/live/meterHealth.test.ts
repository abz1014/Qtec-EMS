import { describe, expect, it } from 'vitest';
import { meterHealthOf, meterStateOf } from './meterState';
import { newestReadingMs } from './useMeterState';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const ago = (ms: number) => NOW - ms;

describe('meterHealthOf: online within 1 min, stale 1-15 min, offline beyond', () => {
  it('the three bands and their edges', () => {
    expect(meterHealthOf(ago(0), NOW).kind).toBe('online');
    expect(meterHealthOf(ago(59_000), NOW).kind).toBe('online');
    expect(meterHealthOf(ago(60_000), NOW).kind).toBe('online');
    expect(meterHealthOf(ago(60_001), NOW).kind).toBe('stale');
    expect(meterHealthOf(ago(14 * 60_000), NOW).kind).toBe('stale');
    expect(meterHealthOf(ago(15 * 60_000), NOW).kind).toBe('stale');
    expect(meterHealthOf(ago(15 * 60_000 + 1), NOW).kind).toBe('offline');
    expect(meterHealthOf(ago(3 * 3_600_000), NOW).kind).toBe('offline');
  });
  it('never connected is offline; a reading from the future (clock skew) is online', () => {
    expect(meterHealthOf(null, NOW)).toEqual({
      kind: 'offline',
      label: 'Offline: never connected',
    });
    expect(meterHealthOf(undefined, NOW).kind).toBe('offline');
    expect(meterHealthOf(NOW + 5_000, NOW).kind).toBe('online');
  });
  it('the label says how long, in words that do not rely on colour', () => {
    expect(meterHealthOf(ago(5 * 60_000), NOW).label).toBe('Stale: no reading for 5 min');
    expect(meterHealthOf(ago(2 * 3_600_000), NOW).label).toBe('Offline: no reading for 2 h');
    expect(meterHealthOf(ago(3 * 86_400_000), NOW).label).toBe('Offline: no reading for 3 d');
  });
  it('adds no state to the shared meterStateOf: other pages read the same three kinds as before', () => {
    expect(meterStateOf(true, null).kind).toBe('online');
    expect(meterStateOf(false, '2026-12-03T06:55:00Z').kind).toBe('comm_fail');
    expect(meterStateOf(false, null).kind).toBe('never');
  });
});

describe('newestReadingMs', () => {
  it('takes the newest of the overview last_seen and a live value of an online device', () => {
    const live = { online: true, values: { p_total: { v: 1, q: 0, t: '2026-12-03T11:59:30Z' } } };
    expect(newestReadingMs('2026-12-03T11:00:00Z', live as never)).toBe(
      Date.parse('2026-12-03T11:59:30Z'),
    );
    expect(newestReadingMs('2026-12-03T11:59:50Z', live as never)).toBe(
      Date.parse('2026-12-03T11:59:50Z'),
    );
  });
  it('ignores the live values of a device the stream says is offline, and a missing last_seen', () => {
    const off = { online: false, values: { p_total: { v: 1, q: 0, t: '2026-12-03T11:59:30Z' } } };
    expect(newestReadingMs('2026-12-03T11:00:00Z', off as never)).toBe(
      Date.parse('2026-12-03T11:00:00Z'),
    );
    expect(newestReadingMs(null, undefined)).toBeNull();
  });
});
