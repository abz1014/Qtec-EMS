import { describe, expect, it } from 'vitest';
import type { HierarchyNode, NodeEnergy } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { emptyMessage } from './batch';
import { builderMeters, energyGrid, stackSources } from './stack';

const bucket = (ts: string, kwh: number | null) => ({
  ts,
  energy: kwh === null ? null : String(kwh * 1000),
  energyKwh: kwh ?? undefined,
  nOk: 1,
  nGap: 0,
  nReset: 0,
  minutes: 60,
  expectedMinutes: 60,
  complete: true,
});

describe('stackSources (Energy by Meter bars)', () => {
  it('Alpha is its enabled meters (d3 retired, absent); Beta is its Total meter d4 (d5 absent)', () => {
    const s = stackSources(testHierarchy());
    expect(s.map((x) => [x.label, x.deviceIds])).toEqual([
      ['Alpha', ['d1', 'd2']],
      ['Beta', ['d4']],
    ]);
  });
  it('never offers the site total meter as a bar', () => {
    expect(stackSources(testHierarchy()).flatMap((x) => x.deviceIds)).not.toContain('d-main');
  });
  it('looks through supply and transformer nodes', () => {
    const h = testHierarchy();
    const mid = (id: string, parentId: string, kind: 'supply' | 'transformer'): HierarchyNode =>
      ({
        id,
        parentId,
        kind,
        name: id,
        deviceId: null,
        isTotal: false,
        sortOrder: 0,
        path: '',
        depth: 0,
      }) as HierarchyNode;
    h.nodes = h.nodes.map((n) =>
      n.parentId === 's' && n.kind === 'area' ? { ...n, parentId: 'tx' } : n,
    );
    h.nodes.splice(1, 0, mid('sup', 's', 'supply'), mid('tx', 'sup', 'transformer'));
    expect(stackSources(h).map((x) => x.label)).toEqual(['Alpha', 'Beta']);
  });
  it('drops a retired meter sitting directly under the site', () => {
    const h = testHierarchy();
    h.nodes.push({ ...h.nodes[1]!, id: 'm9', name: 'Gone', deviceId: 'd9', isTotal: false });
    h.retired.push({ id: 'd9', name: 'Gone', enabled: false, nodeId: 'm9' });
    expect(stackSources(h).flatMap((x) => x.deviceIds)).not.toContain('d9');
  });
  it('is empty without a hierarchy', () => {
    expect(stackSources(undefined)).toEqual([]);
  });
});

describe('builderMeters', () => {
  it('offers enabled meters only', () => {
    const ids = builderMeters(testHierarchy()).map((m) => m.deviceId);
    expect(ids).toEqual(['d-main', 'd1', 'd2', 'd4', 'd5']);
  });
});

describe('energyGrid (kWh from the energy counters)', () => {
  const data = {
    devices: [
      {
        deviceId: 'd1',
        tagKey: 'e_act_del',
        unit: 'kWh',
        total: 3,
        complete: true,
        series: [bucket('2026-12-03T00:00:00Z', 1), bucket('2026-12-03T01:00:00Z', null)],
      },
      {
        deviceId: 'd2',
        tagKey: 'e_act_del',
        unit: 'Wh',
        total: 2,
        complete: true,
        series: [bucket('2026-12-03T00:00:00Z', 2), bucket('2026-12-03T01:00:00Z', 4)],
      },
    ],
  } as unknown as NodeEnergy;
  it('reads kWh per bucket (Wh converted) and sums a source over its devices, gaps stay null', () => {
    const g = energyGrid(data, [{ deviceIds: ['d1'] }, { deviceIds: ['d1', 'd2'] }]);
    expect(g.values[0]).toEqual([1, null]);
    expect(g.values[1]).toEqual([3, 4]);
  });
  it('does not use a kW average: a day bucket is the day energy', () => {
    const day = {
      devices: [
        {
          deviceId: 'd1',
          tagKey: 'e_act_del',
          unit: 'kWh',
          total: 240,
          complete: true,
          series: [bucket('2026-12-03T00:00:00Z', 240)],
        },
      ],
    } as unknown as NodeEnergy;
    expect(energyGrid(day, [{ deviceIds: ['d1'] }]).values[0]).toEqual([240]);
  });
});

describe('emptyMessage', () => {
  it('names a missing site total meter', () => {
    expect(emptyMessage({ errors: ['no_total_meter', 'no_total_meter'] })).toBe(
      'No site total meter configured',
    );
  });
  it('is the plain no-data text otherwise', () => {
    expect(emptyMessage({ errors: [null] })).toBe('No data in this period.');
    expect(emptyMessage({ errors: ['no_total_meter', null] })).toBe('No data in this period.');
    expect(emptyMessage({ errors: [] })).toBe('No data in this period.');
  });
});

describe('partial hierarchy answers', () => {
  it('a response without nodes (stubbed or still loading) yields no meters and no bars', () => {
    const bad = {} as unknown as Parameters<typeof builderMeters>[0];
    expect(builderMeters(bad)).toEqual([]);
    expect(stackSources(bad)).toEqual([]);
    const noRetired = { ...testHierarchy(), retired: undefined } as unknown as Parameters<
      typeof builderMeters
    >[0];
    expect(stackSources(noRetired)).toEqual([]);
  });
});
