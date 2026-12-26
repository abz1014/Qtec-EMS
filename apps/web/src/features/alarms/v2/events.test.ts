import { describe, expect, it } from 'vitest';
import type { EventItem } from '@qtech-ems/contracts';
import { eventsFromCommAlarms } from './events';
import { alarm } from './testData';

const comm = (over: Parameters<typeof alarm>[0]) =>
  alarm({
    kind: 'comm_loss',
    ruleType: 'comm_loss',
    category: 'system_health',
    deviceId: 'mtr-13',
    deviceName: 'Lighting & Office',
    ...over,
  });
const ev = (id: string, time: string, kind: string, deviceId = 'mtr-13'): EventItem => ({
  id,
  time,
  deviceId,
  kind,
  detail: {},
});

describe('eventsFromCommAlarms', () => {
  it('an alarm ended because its meter was replaced says so, with no "restored" line (F-11)', () => {
    const out = eventsFromCommAlarms([
      comm({
        id: 'c9',
        state: 'cleared',
        startedAt: '2026-12-08T16:00:00Z',
        clearedAt: '2026-12-08T16:04:00Z',
        detail: { clearReason: 'meter_replaced' },
      }),
    ]);
    expect(out.map((e) => [e.cat, e.text])).toEqual([
      ['Communication', 'Communication failed: Lighting & Office'],
      ['Communication', 'Meter replaced: Lighting & Office'],
    ]);
  });
  it('a retired meter, whose alarm was cleared by the rule going away, gets no "restored" line (X3Q-P2R-06)', () => {
    const out = eventsFromCommAlarms([
      comm({
        id: 'c1',
        state: 'cleared',
        startedAt: '2026-12-08T16:00:00Z',
        clearedAt: '2026-12-08T16:04:00Z',
        detail: { clearReason: 'rule_removed' },
      }),
    ]);
    expect(out.map((e) => e.text)).toEqual(['Communication failed: Lighting & Office']);
  });
  it('a row closed at start-up with no clearReason (retired pm-01, detail {}) gets no "restored" line (X3Q-P3-02)', () => {
    const out = eventsFromCommAlarms([
      comm({
        id: 'c3',
        state: 'cleared',
        startedAt: '2026-12-08T16:00:00Z',
        clearedAt: '2026-12-08T16:04:00Z',
        detail: {},
        acknowledgedAt: '2026-12-08T16:04:00Z',
        acknowledgedBy: 'system',
        ackNote: 'closed at start-up: the engine did not take it over',
      }),
    ]);
    expect(out.map((e) => e.text)).toEqual(['Communication failed: Lighting & Office']);
    const other = eventsFromCommAlarms([
      comm({
        id: 'c4',
        state: 'cleared',
        startedAt: '2026-12-08T16:00:00Z',
        clearedAt: '2026-12-08T16:04:00Z',
        detail: { clearReason: 'startup_close' },
      }),
    ]);
    expect(other).toHaveLength(1);
  });
  it('a user named "system" acknowledging later does not hide the "restored" line', () => {
    const out = eventsFromCommAlarms([
      comm({
        id: 'c5',
        state: 'cleared',
        startedAt: '2026-12-08T16:00:00Z',
        clearedAt: '2026-12-08T16:04:00Z',
        detail: {},
        acknowledgedAt: '2026-12-08T16:09:00Z',
        acknowledgedBy: 'system',
        ackNote: 'closed at start-up: checked by hand',
      }),
    ]);
    expect(out.map((x) => x.text)).toContain('Communication restored: Lighting & Office');
  });
  it('a real recovery still reads "restored"', () => {
    const out = eventsFromCommAlarms([
      comm({
        id: 'c2',
        state: 'cleared',
        startedAt: '2026-12-08T16:00:00Z',
        clearedAt: '2026-12-08T16:04:00Z',
      }),
    ]);
    expect(out.map((e) => e.text)).toEqual([
      'Communication failed: Lighting & Office',
      'Communication restored: Lighting & Office',
    ]);
  });
  it('"failed" carries the time of the meter\'s own comm_fail event, not the later alarm raise (X3Q-P2R-07)', () => {
    const out = eventsFromCommAlarms(
      [
        comm({
          id: 'c3',
          state: 'cleared',
          startedAt: '2026-12-08T16:15:08Z',
          clearedAt: '2026-12-08T16:16:10Z',
        }),
      ],
      [
        ev('f', '2026-12-08T16:14:37Z', 'comm_fail'),
        ev('o', '2026-12-08T16:14:37Z', 'comm_fail', 'other'),
        ev('r', '2026-12-08T16:16:05Z', 'comm_restored'),
      ],
    );
    expect(out.map((e) => [e.text, new Date(e.t).toISOString()])).toEqual([
      ['Communication failed: Lighting & Office', '2026-12-08T16:14:37.000Z'],
      ['Communication restored: Lighting & Office', '2026-12-08T16:16:05.000Z'],
    ]);
  });
  it('without a matching event the alarm time is kept; an event of a day before is not taken', () => {
    const out = eventsFromCommAlarms(
      [comm({ id: 'c4', startedAt: '2026-12-08T16:15:08Z' })],
      [ev('old', '2026-12-07T16:14:00Z', 'comm_fail')],
    );
    expect(new Date(out[0]!.t).toISOString()).toBe('2026-12-08T16:15:08.000Z');
  });
  it('a meter retired while running (alarm suppressed, still active) shows no "restored" row (X3Q-P2R-06)', () => {
    const out = eventsFromCommAlarms([
      comm({ id: 'c5', suppressed: true, startedAt: '2026-12-08T16:00:00Z' }),
    ]);
    expect(out.map((e) => e.text)).toEqual(['Communication failed: Lighting & Office']);
  });
  it('a comm_restored event from before the alarm started is not used', () => {
    const out = eventsFromCommAlarms(
      [
        comm({
          id: 'c6',
          state: 'cleared',
          startedAt: '2026-12-08T16:15:00Z',
          clearedAt: '2026-12-08T16:16:00Z',
        }),
      ],
      [ev('early', '2026-12-08T16:10:00Z', 'comm_restored')],
    );
    expect(new Date(out[1]!.t).toISOString()).toBe('2026-12-08T16:16:00.000Z');
  });
});
