import { describe, expect, it } from 'vitest';
import {
  alarmDeltas,
  buildCommsModel,
  endpointText,
  rememberLastSeen,
  TYPE_DASH,
  TYPE_LABEL,
} from './model';
import { genTopology } from './testData';

const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);
const none = new Map<string, boolean>();

describe('comms model', () => {
  it('marks a meter ok, attention (alarm or bad data) or offline', () => {
    const t = genTopology(1, 3, { offline: (id) => id === 'dev-1-3', now: NOW });
    t.connections[0]!.devices[0]!.activeAlarms = 2;
    t.connections[0]!.devices[1]!.worstQuality = 'bad_value';
    const m = buildCommsModel(t, none, NOW);
    const [a, b, c] = m.connections[0]!.devices;
    expect(a).toMatchObject({ status: 'attention', tag: '2 alarms' });
    expect(b).toMatchObject({ status: 'attention', tag: 'Bad value' });
    expect(c).toMatchObject({ status: 'offline', tag: 'Offline' });
    expect(c!.sub).toContain('3h 0m ago');
    expect(m.connections[0]!.level).toBe('warn');
    expect(m.collector.level).toBe('warn');
  });

  it('an offline frame from the live stream turns the meter offline before the API catches up', () => {
    const t = genTopology(1, 2, { now: NOW });
    const m = buildCommsModel(t, new Map([['dev-1-2', false]]), NOW);
    expect(m.connections[0]!.devices[1]!.status).toBe('offline');
    expect(m.connections[0]!.devices[0]!.status).toBe('ok');
    // a live online flag never revives a meter the API reports offline
    const t2 = genTopology(1, 1, { offline: () => true, now: NOW });
    expect(buildCommsModel(t2, new Map([['dev-1-1', true]]), NOW).onlineCount).toBe(0);
  });

  it('levels: all online ok, none online bad; an empty connection is neutral and does not degrade the collector', () => {
    const t = genTopology(2, 2, { offline: (id) => id.startsWith('dev-2'), now: NOW });
    t.connections.push({
      id: 'empty',
      type: 'unknown',
      endpoint: null,
      online: false,
      devices: [],
    });
    const m = buildCommsModel(t, none, NOW);
    expect(m.connections.map((c) => c.level)).toEqual(['ok', 'bad', 'idle']);
    expect(m.connections[2]!.sub).toMatch(/No meters/);
    expect(m.collector.level).toBe('warn'); // from the offline connection, not the empty one
    const only = genTopology(1, 2, { now: NOW });
    only.connections.push({
      id: 'empty',
      type: 'unknown',
      endpoint: null,
      online: false,
      devices: [],
    });
    expect(buildCommsModel(only, none, NOW).collector.level).toBe('ok');
    const all = buildCommsModel(genTopology(1, 2, { offline: () => true, now: NOW }), none, NOW);
    expect(all.collector.level).toBe('bad');
  });

  it('the collector follows collector.online and shows configAppliedAt', () => {
    const t = genTopology(1, 2, { now: NOW });
    t.collector.online = false;
    expect(buildCommsModel(t, none, NOW).collector.level).toBe('bad');
    t.collector.online = true;
    t.collector.configAppliedAt = new Date(NOW - 3_600_000).toISOString();
    const m = buildCommsModel(t, none, NOW);
    expect(m.collector.level).toBe('ok');
    expect(m.collector.applied).toMatch(/^Configuration applied /);
    t.collector.configAppliedAt = null;
    expect(buildCommsModel(t, none, NOW).collector.applied).toBe('No configuration applied yet');
  });

  it('bad_value or config_error data is attention (reachable); comm_fail or no reading is offline', () => {
    const t = genTopology(1, 4, { now: NOW });
    const [a, b, c, d] = t.connections[0]!.devices;
    for (const x of [a!, b!, c!, d!]) x.online = false;
    a!.worstQuality = 'bad_value';
    b!.worstQuality = 'config_error';
    c!.worstQuality = 'comm_fail';
    d!.worstQuality = null;
    const m = buildCommsModel(t, none, NOW).connections[0]!.devices;
    expect(m.map((x) => x.status)).toEqual(['attention', 'attention', 'offline', 'offline']);
    expect(m[0]).toMatchObject({ tag: 'Bad value', online: true });
    expect(m[1]!.tag).toBe('Config error');
    // the stream reporting a loss still wins
    expect(
      buildCommsModel(t, new Map([['dev-1-1', false]]), NOW).connections[0]!.devices[0]!.status,
    ).toBe('offline');
  });

  it('never-connected meter says so; types come from the data', () => {
    const t = genTopology(1, 1, { type: 'modbus_rtu', offline: () => true, now: NOW });
    t.connections[0]!.devices[0]!.lastSeen = null;
    t.connections[0]!.devices[0]!.worstQuality = null;
    const m = buildCommsModel(t, none, NOW);
    expect(m.connections[0]!.devices[0]!.sub).toContain('never connected');
    expect(m.connections[0]!.typeLabel).toBe('Modbus RTU');
    expect(m.types).toEqual(['modbus_rtu']);
    expect(m.connections[0]!.typeTag).toBe('Modbus RTU');
  });

  it('a meter that just went offline keeps "last seen" although the API lastSeen turned null (X3Q-P1-03)', () => {
    const seen = new Map<string, number>();
    const before = genTopology(1, 1, { now: NOW });
    rememberLastSeen(before, seen);
    // 15 s later: every latest row is comm_fail, so the API has no good reading time any more.
    const after = genTopology(1, 1, { offline: () => true, now: NOW + 15_000 });
    const dev = after.connections[0]!.devices[0]!;
    dev.lastSeen = null;
    const sub = buildCommsModel(after, none, NOW + 15_000, seen).connections[0]!.devices[0]!.sub;
    expect(sub).toContain('last seen');
    expect(sub).not.toContain('never connected');
    // with nothing remembered (page opened after the fault) the meter was still reached: not "never connected"
    const cold = buildCommsModel(after, none, NOW + 15_000).connections[0]!.devices[0]!.sub;
    expect(cold).not.toContain('never connected');
  });

  it('each connection type has its own line style and label', () => {
    const dashes = Object.values(TYPE_DASH);
    expect(new Set(dashes).size).toBe(dashes.length);
    const labels = Object.values(TYPE_LABEL);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('formats endpoints', () => {
    expect(endpointText(null)).toBe('');
    expect(endpointText({ host: '192.0.2.1', port: 502, serialPort: null, baud: null })).toBe(
      '192.0.2.1:502',
    );
    expect(endpointText({ host: null, port: null, serialPort: 'COM3', baud: 9600 })).toBe(
      'COM3 at 9600 baud',
    );
  });
});

describe('alarm frames move a meter count (SSE store, no topology refetch)', () => {
  const tick = (at: number, deviceId: string | null, was: boolean, counted: boolean) => ({
    at,
    deviceId,
    was,
    counted,
  });

  it('adds a pickup and removes a clear, only for frames newer than the snapshot', () => {
    const d = alarmDeltas(
      [
        tick(100, 'dev-1-1', false, true), // before the snapshot: the topology already has it
        tick(300, 'dev-1-1', false, true),
        tick(310, 'dev-1-2', true, false),
        tick(320, 'dev-1-3', true, true), // no change
        tick(330, null, false, true), // a site-wide alarm belongs to no meter
      ],
      200,
    );
    expect([...d]).toEqual([
      ['dev-1-1', 1],
      ['dev-1-2', -1],
    ]);
  });

  it('the live count is the snapshot plus the frames, never below zero, and sets the tag and status', () => {
    const t = genTopology(1, 2, { now: NOW });
    t.connections[0]!.devices[1]!.activeAlarms = 1;
    const m = buildCommsModel(
      t,
      none,
      NOW,
      new Map(),
      new Map([
        ['dev-1-1', 1],
        ['dev-1-2', -3],
      ]),
    );
    const [a, b] = m.connections[0]!.devices;
    expect(a).toMatchObject({ activeAlarms: 1, status: 'attention', tag: '1 alarm' });
    expect(b).toMatchObject({ activeAlarms: 0, status: 'ok', tag: '' });
  });
});
