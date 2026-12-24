import type { DeviceRecord, LatestRecord } from '../history/history.repository';
import {
  buildTopology,
  canSeeEndpoint,
  isCountedAd3,
  parseSpecConnections,
  worstQuality,
  type BuildInput,
} from './topology.mapping';

const NOW = new Date('2026-12-07T10:00:00Z');
const ago = (s: number) => new Date(NOW.getTime() - s * 1000);

const dev = (id: string, connection: string, over: Partial<DeviceRecord> = {}): DeviceRecord => ({
  id,
  name: `Name ${id}`,
  template: 'tpl',
  unit_id: 1,
  connection,
  enabled: true,
  ...over,
});
const rec = (device_id: string, key: string, quality: number, time: Date): LatestRecord => ({
  device_id,
  key,
  unit: null,
  is_counter: false,
  value: quality === 0 ? 1 : null,
  quality,
  time,
});

const SPEC = {
  Site: { ID: 's1' },
  connections: [
    { id: 'c-tcp', type: 'modbus_tcp', host: '10.1.2.3', port: 502, timeout: '2s' },
    { id: 'c-rtu', type: 'modbus_rtu', serial_port: 'COM3', baud: 9600, parity: 'N' },
    { id: 'c-empty', type: 'modbus_tcp', host: '10.1.2.9', port: 502 },
  ],
  database: { host: 'db', password_env: 'SECRET_PW' },
};

function input(over: Partial<BuildInput> = {}): BuildInput {
  return {
    siteId: 's1',
    now: NOW,
    version: '1.2.3',
    onlineThresholdMs: 60_000,
    role: 'engineer',
    devices: [
      dev('a', 'c-tcp', { unit_id: 2 }),
      dev('b', 'c-tcp', { unit_id: 1 }),
      dev('c', 'c-rtu'),
      dev('gone', 'c-tcp', { enabled: false }),
    ],
    nodeOfDevice: new Map([['a', 'node-a']]),
    latest: [
      rec('a', 'p', 0, ago(10)),
      rec('a', 'q', 3, ago(10)),
      rec('b', 'p', 0, ago(600)),
      rec('c', 'p', 2, ago(5)),
      rec('gone', 'p', 0, ago(1)),
    ],
    lastGood: [],
    alarmsByDevice: new Map([['a', 2]]),
    specConnections: parseSpecConnections(SPEC),
    configAppliedAt: ago(3600),
    ...over,
  };
}

describe('buildTopology with connections[] in the config', () => {
  const t = buildTopology(input());

  it('lists every configured connection, empty ones too, with type and endpoint', () => {
    expect(t.source).toBe('config');
    expect(t.connections.map((c) => c.id)).toEqual(['c-empty', 'c-rtu', 'c-tcp']);
    const tcp = t.connections.find((c) => c.id === 'c-tcp')!;
    expect(tcp.type).toBe('modbus_tcp');
    expect(tcp.endpoint).toEqual({ host: '10.1.2.3', port: 502, serialPort: null, baud: null });
    expect(t.connections.find((c) => c.id === 'c-rtu')!.endpoint).toEqual({
      host: null,
      port: null,
      serialPort: 'COM3',
      baud: 9600,
    });
    const empty = t.connections.find((c) => c.id === 'c-empty')!;
    expect(empty.devices).toEqual([]);
    expect(empty.online).toBe(false);
  });

  it('groups devices, excludes retired ones and orders by unit id', () => {
    const tcp = t.connections.find((c) => c.id === 'c-tcp')!;
    expect(tcp.devices.map((d) => d.id)).toEqual(['b', 'a']);
  });

  it('computes online, lastSeen, worstQuality, alarms and node', () => {
    const a = t.connections.find((c) => c.id === 'c-tcp')!.devices.find((d) => d.id === 'a')!;
    expect(a).toMatchObject({
      online: true,
      lastSeen: ago(10).toISOString(),
      worstQuality: 'bad_value',
      activeAlarms: 2,
      nodeId: 'node-a',
    });
    const b = t.connections.find((c) => c.id === 'c-tcp')!.devices.find((d) => d.id === 'b')!;
    expect(b).toMatchObject({ online: false, worstQuality: 'good', nodeId: null, activeAlarms: 0 });
    const c = t.connections.find((x) => x.id === 'c-rtu')!.devices[0]!;
    expect(c).toMatchObject({ online: false, lastSeen: null, worstQuality: 'comm_fail' });
    expect(t.connections.find((x) => x.id === 'c-tcp')!.online).toBe(true);
    expect(t.collector).toEqual({
      online: true,
      lastSeen: ago(10).toISOString(),
      configAppliedAt: ago(3600).toISOString(),
    });
    expect(t.server).toEqual({ version: '1.2.3', online: true });
  });

  it('F-17b: lastSeen is the newer of the current good value and the stored time', () => {
    const r = buildTopology(
      input({
        lastGood: [
          { device_id: 'a', last_bucket: ago(3600) },
          { device_id: 'b', last_bucket: ago(120) },
          { device_id: 'c', last_bucket: ago(5) },
        ],
      }),
    );
    const d = new Map(r.connections.flatMap((c) => c.devices).map((x) => [x.id, x]));
    expect(d.get('a')!.lastSeen).toBe(ago(10).toISOString());
    expect(d.get('b')!.lastSeen).toBe(ago(120).toISOString());
    // every newest row of c failed: it has been seen, but it is not answering now
    expect(d.get('c')).toMatchObject({ online: false, lastSeen: ago(5).toISOString() });
    // c's stored time (5 s) is newer than any current good value: the collector does not take it
    expect(r.collector.lastSeen).toBe(ago(10).toISOString());
  });

  it('a device that has no stored value has null quality and is offline', () => {
    const r = buildTopology(input({ latest: [] }));
    const d = r.connections.flatMap((c) => c.devices);
    expect(d.every((x) => !x.online && x.worstQuality === null && x.lastSeen === null)).toBe(true);
    expect(r.collector.online).toBe(false);
  });
});

describe('buildTopology redaction', () => {
  it.each(['viewer', 'operator'] as const)('%s gets no endpoint', (role) => {
    const t = buildTopology(input({ role }));
    expect(t.connections.every((c) => c.endpoint === null)).toBe(true);
    expect(JSON.stringify(t)).not.toMatch(/10\.1\.2|COM3|9600/);
  });
  it('engineer and admin see it', () => {
    expect(canSeeEndpoint('engineer')).toBe(true);
    expect(canSeeEndpoint('admin')).toBe(true);
    expect(canSeeEndpoint('operator')).toBe(false);
  });
  it('never returns password_env or database settings', () => {
    const s = JSON.stringify(buildTopology(input()));
    expect(s).not.toMatch(/SECRET_PW|password|database|timeout|parity/i);
  });
});

describe('buildTopology fallback without connections[]', () => {
  const t = buildTopology(input({ specConnections: parseSpecConnections({ Site: {} }) }));
  it('groups by device.connection with unknown type and no endpoint', () => {
    expect(t.source).toBe('devices');
    expect(t.connections.map((c) => c.id)).toEqual(['c-rtu', 'c-tcp']);
    expect(t.connections.every((c) => c.type === 'unknown' && c.endpoint === null)).toBe(true);
  });
  it('works with no revision at all', () => {
    const r = buildTopology(input({ specConnections: null, configAppliedAt: null }));
    expect(r.source).toBe('devices');
    expect(r.collector.configAppliedAt).toBeNull();
  });
});

describe('parseSpecConnections', () => {
  it('is null for no or empty connections and non-objects', () => {
    expect(parseSpecConnections(null)).toBeNull();
    expect(parseSpecConnections({ connections: [] })).toBeNull();
    expect(parseSpecConnections({ connections: 'x' })).toBeNull();
  });
  it('reads Go-style keys and maps unknown types', () => {
    expect(
      parseSpecConnections({
        Connections: [{ ID: 'x', Type: 'weird', SerialPort: 'ttyS0', Baud: 19200 }],
      }),
    ).toEqual([
      { id: 'x', type: 'unknown', host: null, port: null, serialPort: 'ttyS0', baud: 19200 },
    ]);
  });
});

describe('worstQuality', () => {
  it('orders good < bad_value < config_error < comm_fail', () => {
    expect(worstQuality([])).toBeNull();
    expect(worstQuality([0, 0])).toBe('good');
    expect(worstQuality([0, 3])).toBe('bad_value');
    expect(worstQuality([3, 4])).toBe('config_error');
    expect(worstQuality([4, 2, 0])).toBe('comm_fail');
  });
});

describe('isCountedAd3', () => {
  const now = NOW.getTime();
  it('counts active and returned-to-normal-unacknowledged', () => {
    expect(isCountedAd3({ state: 'active', priority: 'high' }, now)).toBe(true);
    expect(isCountedAd3({ state: 'cleared', acknowledgedAt: null }, now)).toBe(true);
  });
  it('does not count acknowledged cleared, info, suppressed or shelved', () => {
    expect(isCountedAd3({ state: 'cleared', acknowledgedAt: ago(1) }, now)).toBe(false);
    expect(isCountedAd3({ state: 'active', priority: 'info' }, now)).toBe(false);
    expect(isCountedAd3({ state: 'active', suppressed: true }, now)).toBe(false);
    expect(isCountedAd3({ state: 'active', shelvedUntil: new Date(now + 1000) }, now)).toBe(false);
    expect(isCountedAd3({ state: 'active', shelvedUntil: new Date(now - 1000) }, now)).toBe(true);
  });
});
