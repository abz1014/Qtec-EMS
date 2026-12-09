import { describe, expect, it } from 'vitest';
import type { Health } from '@qtech-ems/contracts';
import { buildCommsModel } from '../model';
import { genTopology } from '../testData';
import {
  QUEUE_BACKLOG,
  buildHealthModel,
  countSystemAlarms,
  mapAlarmWrites,
  worstState,
  type HealthInput,
} from './model';

const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);
const stats = { queued: 0, coalesced: 0, extremesMerged: 0, dropped: 0, deadLetters: 0 };
const ok: Health = { status: 'ok', db: 'up', live: 'up', version: 'x', alarmWrites: stats };

function input(over: Partial<HealthInput> = {}, offline?: (id: string) => boolean): HealthInput {
  return {
    health: ok,
    healthError: false,
    stream: 'live',
    comms: buildCommsModel(genTopology(1, 3, { offline, now: NOW }), new Map(), NOW),
    alarms: [],
    alarmsError: false,
    alarmsMore: false,
    ...over,
  };
}

describe('mapAlarmWrites', () => {
  it('maps every /health counter to a labelled row', () => {
    const rows = mapAlarmWrites({
      queued: 4,
      coalesced: 7,
      extremesMerged: 2,
      dropped: 0,
      deadLetters: 0,
    })!;
    expect(rows.map((r) => [r.key, r.label, r.value, r.state])).toEqual([
      ['queued', 'Queued', 4, 'ok'],
      ['coalesced', 'Merged', 7, 'ok'],
      ['extremesMerged', 'Peaks merged', 2, 'ok'],
      ['dropped', 'Dropped', 0, 'ok'],
      ['deadLetters', 'Given up', 0, 'ok'],
    ]);
  });

  it('lost writes are a problem, a long queue is attention', () => {
    const by = (s: Partial<typeof stats>) =>
      Object.fromEntries(mapAlarmWrites({ ...stats, ...s })!.map((r) => [r.key, r.state]));
    expect(by({ dropped: 1 }).dropped).toBe('bad');
    expect(by({ deadLetters: 2 }).deadLetters).toBe('bad');
    expect(by({ queued: QUEUE_BACKLOG }).queued).toBe('ok');
    expect(by({ queued: QUEUE_BACKLOG + 1 }).queued).toBe('warn');
  });

  it('is null without the engine, and bad numbers count as zero', () => {
    expect(mapAlarmWrites(undefined)).toBeNull();
    const rows = mapAlarmWrites({ queued: -3, coalesced: Number.NaN, dropped: 2.9 })!;
    expect(rows.map((r) => r.value)).toEqual([0, 0, 0, 2, 0]);
  });
});

describe('countSystemAlarms', () => {
  it('counts open communication-loss and stale alarms only', () => {
    expect(
      countSystemAlarms([
        { kind: 'comm_loss', state: 'active' },
        { kind: 'comm_loss', state: 'cleared', acknowledgedAt: null },
        { kind: 'comm_loss', state: 'cleared', acknowledgedAt: '2026-12-07T09:00:00Z' },
        { kind: 'stale', state: 'active' },
        { kind: 'system', state: 'active' },
      ]),
    ).toEqual({ commLoss: 2, stale: 1 });
    expect(
      countSystemAlarms([
        { kind: 'comm_loss', state: 'active', priority: 'info' },
        { kind: 'comm_loss', state: 'cleared', acknowledgedAt: null, priority: 'info' },
        { kind: 'comm_loss', state: 'active', priority: 'high' },
        { kind: 'stale', state: 'active', priority: 'low', suppressed: true },
      ]),
    ).toEqual({ commLoss: 1, stale: 0 });
    expect(countSystemAlarms(undefined)).toEqual({ commLoss: 0, stale: 0 });
  });
});

describe('buildHealthModel', () => {
  it('is all ok for a healthy site', () => {
    const m = buildHealthModel(input());
    expect(m.overall).toBe('ok');
    expect(m.items.map((i) => [i.id, i.state])).toEqual([
      ['server', 'ok'],
      ['upstream', 'ok'],
      ['live', 'ok'],
      ['collector', 'ok'],
    ]);
    expect(m.offline).toEqual([]);
  });

  it('upstream down is a problem; the stream down is attention; connecting is unknown', () => {
    expect(buildHealthModel(input({ health: { ...ok, live: 'down' } })).items[1]).toMatchObject({
      state: 'bad',
    });
    expect(buildHealthModel(input({ stream: 'down' })).items[2]).toMatchObject({ state: 'warn' });
    expect(buildHealthModel(input({ stream: 'connecting' })).items[2]).toMatchObject({
      state: 'unknown',
    });
  });

  it('a database that is down or an unreadable /health is a problem', () => {
    const down = buildHealthModel(input({ health: { ...ok, status: 'degraded', db: 'down' } }));
    expect(down.items[0]).toMatchObject({ state: 'bad', text: 'Database not reachable' });
    expect(
      buildHealthModel(input({ health: undefined, healthError: true })).items[0],
    ).toMatchObject({
      state: 'bad',
    });
    expect(buildHealthModel(input({ health: undefined })).items[0]).toMatchObject({
      state: 'unknown',
    });
    expect(buildHealthModel(input({ health: undefined })).counters).toBeNull();
  });

  it('lists offline meters with their connection, and the collector reflects them', () => {
    const m = buildHealthModel(input({}, (id) => id === 'dev-1-2'));
    expect(m.offline).toMatchObject([{ id: 'dev-1-2', name: 'Meter 1.2', connection: 'conn-1' }]);
    expect(m.items[3]).toMatchObject({ state: 'warn' });
    expect(m.overall).toBe('warn');
  });

  it('shows counts only: no host, port or address is carried', () => {
    const t = genTopology(1, 1, { type: 'modbus_tcp', now: NOW });
    t.connections[0]!.endpoint = { host: '10.1.2.3', port: 502 } as never;
    const m = buildHealthModel(input({ comms: buildCommsModel(t, new Map(), NOW) }));
    expect(JSON.stringify(m)).not.toMatch(/10\.1\.2\.3|502/);
  });

  it('alarm counts are unknown until the list loads, and a floor when more exist', () => {
    expect(buildHealthModel(input({ alarms: undefined })).alarms.known).toBe(false);
    const m = buildHealthModel(
      input({ alarms: [{ kind: 'stale', state: 'active' }], alarmsMore: true }),
    );
    expect(m.alarms).toEqual({ commLoss: 0, stale: 1, known: true, atLeast: true });
    expect(m.overall).toBe('warn');
  });

  it('worstState ranks bad over warn over ok over unknown', () => {
    expect(worstState(['ok', 'warn', 'bad'])).toBe('bad');
    expect(worstState(['unknown', 'ok'])).toBe('ok');
    expect(worstState(['unknown'])).toBe('unknown');
    expect(worstState([])).toBe('unknown');
  });
});
