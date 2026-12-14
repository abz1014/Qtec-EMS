import { describe, expect, it } from 'vitest';
import type { IncidentDetailDto, IncidentListResponse } from '@qtech-ems/contracts';
import type { AlarmV2Dto } from '@/features/alarms/v2/contract';
import { v2Defaults, type AlarmsV2Source } from './alarms';
import { groupIncidents, incidentOfAlarm } from './incidentModel';
import { createIncidentsHandler, incidentsHandler } from './incidents';
import { topologyHandler } from './topology';

const call = (h: typeof incidentsHandler, path: string, method = 'GET') =>
  h({ path: path.split('?')[0]!, method, url: new URL(`http://x${path}`), headers: new Headers() });

const T0 = Date.parse('2026-12-07T08:00:00Z');
let n = 0;
function alarm(over: Partial<AlarmV2Dto> & { deviceId: string; at: number }): AlarmV2Dto {
  n += 1;
  const { at, ...rest } = over;
  return v2Defaults(
    {
      id: `a-${n}`,
      siteId: 'site1',
      ruleId: 'r',
      kind: 'comm_loss',
      deviceId: over.deviceId,
      priority: 'high',
      state: 'active',
      startedAt: new Date(at).toISOString(),
      clearedAt: null,
      peakValue: null,
      lastValue: null,
      threshold: null,
      unit: '',
      tagKey: null,
      direction: 'lost',
      detail: {},
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    },
    { deviceName: `Unit ${over.deviceId}`, ...rest },
  );
}
const source = (list: AlarmV2Dto[]): AlarmsV2Source => ({
  alarms: () => list,
  ack: () => true,
  now: () => T0,
});

describe('mock incident grouping', () => {
  it('an all-off of 5 meters is exactly one incident with 5 devices', () => {
    const list = ['u1', 'u2', 'u3', 'u4', 'u5'].map((d, k) =>
      alarm({ deviceId: d, at: T0 + k * 2_000 }),
    );
    list.push(
      alarm({
        deviceId: 'u9',
        kind: 'voltage_ln',
        ruleType: 'voltage_ln',
        direction: 'low',
        category: 'power_quality',
        priority: 'medium',
        at: T0,
      }),
    );
    const incs = groupIncidents(list);
    const off = incs.filter((i) => i.signature.includes('comm_loss'));
    expect(off).toHaveLength(1);
    expect(off[0]).toMatchObject({
      deviceCount: 5,
      alarmCount: 5,
      maxPriority: 'high',
      endedAt: null,
    });
    expect(off[0]!.title).toBe('Communication lost on 5 meters');
    expect(off[0]!.alarmIds).toHaveLength(5);
    expect(incs).toHaveLength(2);
  });
  it('pick-ups far apart are separate incidents; closed when every member cleared', () => {
    const a = alarm({
      deviceId: 'u1',
      at: T0,
      state: 'cleared',
      clearedAt: new Date(T0 + 60_000).toISOString(),
    });
    const b = alarm({ deviceId: 'u2', at: T0 + 3_600_000 });
    const incs = groupIncidents([a, b]);
    expect(incs).toHaveLength(2);
    expect(incs[0]!.id).toBe(`inc-${b.id}`);
    expect(incs[1]!.endedAt).toBe(new Date(T0 + 60_000).toISOString());
  });
  it('incidentOfAlarm finds the incident without the ids', () => {
    const a = alarm({ deviceId: 'u1', at: T0 });
    const inc = incidentOfAlarm(a, [a]);
    expect(inc).toMatchObject({ deviceCount: 1 });
    expect(inc).not.toHaveProperty('alarmIds');
  });
});

describe('GET /incidents (mock)', () => {
  const list = Array.from({ length: 5 }, (_, k) =>
    alarm({ deviceId: `d${k}`, at: T0 + k * 3_600_000 }),
  );
  const h = createIncidentsHandler(() => source(list));
  it('pages newest first with a cursor and matches the API shapes', async () => {
    const p1 = (await call(h, '/incidents?limit=2')!.json()) as IncidentListResponse;
    expect(p1.items.map((i) => i.id)).toEqual([`inc-${list[4]!.id}`, `inc-${list[3]!.id}`]);
    expect(p1.nextCursor).toBe('2');
    expect(p1.items[0]).not.toHaveProperty('alarmIds');
    const p3 = (await call(h, '/incidents?limit=2&cursor=4')!.json()) as IncidentListResponse;
    expect(p3.items).toHaveLength(1);
    expect(p3.nextCursor).toBeNull();
  });
  it('filters open, rejects bad limits', async () => {
    expect(call(h, '/incidents?limit=0')!.status).toBe(400);
    expect(call(h, '/incidents?limit=201')!.status).toBe(400);
    expect(call(h, '/incidents?open=maybe')!.status).toBe(400);
    const r = (await call(h, '/incidents?open=false')!.json()) as IncidentListResponse;
    expect(r.items).toHaveLength(0);
  });
  it('GET /incidents/:id has alarmIds; unknown is 404; other paths fall through', async () => {
    const id = `inc-${list[0]!.id}`;
    const d = (await call(h, `/incidents/${id}`)!.json()) as IncidentDetailDto;
    expect(d.alarmIds).toEqual([list[0]!.id]);
    expect(call(h, '/incidents/nope')!.status).toBe(404);
    expect(call(h, '/incidents/nope/alarms')!.status).toBe(404);
    expect(call(h, '/alarms/active')).toBeUndefined();
    expect(call(h, '/incidents', 'POST')).toBeUndefined();
  });
});

describe('mock GET /incidents/:id/alarms', () => {
  const many = ['u1', 'u2', 'u3'].map((d, k) => alarm({ deviceId: d, at: T0 + k * 1_000 }));
  const h = createIncidentsHandler(() => source(many));
  it('returns the alarms of the incident newest first and pages', async () => {
    const id = groupIncidents(many)[0]!.id;
    const p1 = (await call(h, `/incidents/${id}/alarms?limit=2`)!.json()) as {
      items: AlarmV2Dto[];
      nextCursor: string | null;
    };
    expect(p1.items.map((a) => a.deviceId)).toEqual(['u3', 'u2']);
    const p2 = (await call(
      h,
      `/incidents/${id}/alarms?limit=2&cursor=${p1.nextCursor}`,
    )!.json()) as {
      items: AlarmV2Dto[];
      nextCursor: string | null;
    };
    expect(p2.items.map((a) => a.deviceId)).toEqual(['u1']);
    expect(p2.nextCursor).toBeNull();
    expect(call(h, `/incidents/${id}/alarms?limit=0`)!.status).toBe(400);
  });
});

describe('X3.S mock stubs', () => {
  it('topology ignores other paths (its own tests are in topology.test.ts)', () => {
    expect(call(topologyHandler, '/devices')).toBeUndefined();
  });
});

describe('mock all-off (?mockAlloff=1)', () => {
  it('adds communication-loss alarms (up to five meters) that group into one incident', async () => {
    const { withAlloff, ALLOFF_KEY } = await import('./mockAlloff');
    const base = source([]);
    expect(withAlloff(base).alarms()).toHaveLength(0);
    sessionStorage.setItem(ALLOFF_KEY, '1');
    try {
      const all = withAlloff(base).alarms();
      const n = all.length;
      expect(n).toBeGreaterThanOrEqual(4);
      expect(n).toBeLessThanOrEqual(5);
      const h = createIncidentsHandler(() => withAlloff(base));
      const r = (await call(h, '/incidents')!.json()) as IncidentListResponse;
      expect(r.items).toHaveLength(1);
      expect(r.items[0]).toMatchObject({ deviceCount: n, alarmCount: n });
    } finally {
      sessionStorage.removeItem(ALLOFF_KEY);
    }
  });
});
