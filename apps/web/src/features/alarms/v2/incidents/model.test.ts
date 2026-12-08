import { describe, expect, it } from 'vitest';
import type { AlarmV2Dto } from '../contract';
import { buildRows, buildTimelineOption, incidentDuration, meterCount, relStart } from './model';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const mk = (id: string, dev: string | null, path: string | null, startMin: number): AlarmV2Dto =>
  ({
    id,
    deviceId: dev,
    deviceName: dev ? `Meter ${dev}` : null,
    nodePath: path,
    priority: 'high',
    state: 'active',
    kind: 'comm_loss',
    ruleType: 'comm_loss',
    ruleName: 'Communication loss',
    direction: 'lost',
    detail: {},
    threshold: null,
    startedAt: new Date(NOW - startMin * 60_000).toISOString(),
    clearedAt: null,
  }) as unknown as AlarmV2Dto;

describe('incident formatting', () => {
  it('relative start, duration, meters', () => {
    expect(relStart(new Date(NOW - 30_000).toISOString(), NOW)).toBe('just now');
    expect(relStart(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe('5 min ago');
    expect(relStart(new Date(NOW - 3.2 * 3_600_000).toISOString(), NOW)).toBe('3.2 h ago');
    expect(relStart(new Date(NOW - 2 * 86_400_000).toISOString(), NOW)).toBe('2 d ago');
    const s = new Date(NOW - 12 * 60_000).toISOString();
    expect(incidentDuration({ startedAt: s, endedAt: null }, NOW)).toBe('ongoing 12 min');
    expect(incidentDuration({ startedAt: s, endedAt: new Date(NOW).toISOString() }, NOW)).toBe(
      '12 min',
    );
    expect(meterCount(1)).toBe('1 meter');
    expect(meterCount(5)).toBe('5 meters');
  });
});

describe('timeline rows', () => {
  const list = [
    mk('a', 'm2', 'Site / Area B / Meter m2', 5),
    mk('b', 'm1', 'Site / Area A / Meter m1', 3),
    mk('c', 'm2', 'Site / Area B / Meter m2', 1),
    mk('d', null, null, 2),
  ];
  it('one row per device, in order of first pick-up', () => {
    const rows = buildRows(list, false);
    expect(rows.map((r) => r.key)).toEqual(['m2', 'm1', '__system']);
    expect(rows[0]!.alarms.map((a) => a.id)).toEqual(['a', 'c']);
  });
  it('group by source sorts rows under their area', () => {
    const rows = buildRows(list, true);
    expect(rows.map((r) => r.group)).toEqual(['Area A', 'Area B', 'Unplaced']);
  });
  it('builds a custom series with one datum per alarm', () => {
    const rows = buildRows(list, false);
    const o = buildTimelineOption(rows, false, NOW, 'x') as {
      series: { type: string; data: unknown[] }[];
      yAxis: { data: string[] };
    };
    expect(o.series[0]!.type).toBe('custom');
    expect(o.series[0]!.data).toHaveLength(4);
    expect(o.yAxis.data).toEqual(['Meter m2', 'Meter m1', 'System']);
  });
});
