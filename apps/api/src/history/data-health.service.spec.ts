import { DataHealthService, minutesInRange } from './data-health.service';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { HistoryRepository } from './history.repository';

describe('minutesInRange', () => {
  it('counts whole minute boundaries in [from, to)', () => {
    const t = (s: string) => new Date(s);
    expect(minutesInRange(t('2025-03-10T00:00:00Z'), t('2025-03-10T01:00:00Z'))).toBe(60);
    expect(minutesInRange(t('2025-03-10T00:00:30Z'), t('2025-03-10T01:00:30Z'))).toBe(60);
    expect(minutesInRange(t('2025-03-10T00:00:00Z'), t('2025-03-10T00:00:30Z'))).toBe(1);
    expect(minutesInRange(t('2025-03-10T00:00:10Z'), t('2025-03-10T00:00:50Z'))).toBe(0);
  });
});

describe('DataHealthService', () => {
  const from = new Date('2025-03-10T00:00:00Z');
  const to = new Date('2025-03-10T01:00:00Z');
  const make = () => {
    const analogTagCounts = jest.fn().mockResolvedValue([
      { device_id: 'a', tags: 2 },
      { device_id: 'b', tags: 1 },
    ]);
    const dataHealth = jest
      .fn()
      .mockResolvedValue([
        { device_id: 'a', good_slots: 90, last_good: new Date('2025-03-10T00:59:00Z') },
      ]);
    const listDevices = jest.fn().mockResolvedValue([]);
    const repo = { analogTagCounts, dataHealth, listDevices } as unknown as HistoryRepository;
    const subtreeDevices = jest.fn().mockResolvedValue({ siteId: 's1', deviceIds: ['a'] });
    const svc = new DataHealthService(repo, { subtreeDevices } as unknown as HierarchyService);
    let now = 1_000;
    svc.now = () => now;
    return { svc, subtreeDevices, analogTagCounts, dataHealth, tick: (ms: number) => (now += ms) };
  };

  it('computes expected slots and percentages; absent devices are 0%', async () => {
    const { svc } = make();
    expect(await svc.summary({ from, to })).toEqual({
      pct: 50,
      goodSlots: 90,
      expectedSlots: 180,
      devices: [
        { id: 'a', pct: 75, lastGood: '2025-03-10T00:59:00.000Z' },
        { id: 'b', pct: 0, lastGood: null },
      ],
    });
  });

  it('caches per (site, from, to) for 60 s', async () => {
    const { svc, dataHealth, tick } = make();
    await svc.summary({ from, to });
    await svc.summary({ from, to });
    expect(dataHealth).toHaveBeenCalledTimes(1);
    await svc.summary({ siteId: 's1', from, to });
    expect(dataHealth).toHaveBeenCalledTimes(2);
    tick(60_000);
    await svc.summary({ from, to });
    expect(dataHealth).toHaveBeenCalledTimes(3);
  });

  it('reports pct null when nothing is expected', async () => {
    const { svc, analogTagCounts } = make();
    analogTagCounts.mockResolvedValue([]);
    expect(await svc.summary({ from, to })).toEqual({
      pct: null,
      goodSlots: 0,
      expectedSlots: 0,
      devices: [],
    });
  });

  it('nodeId restricts to the subtree devices and caches per node', async () => {
    const { svc, subtreeDevices, analogTagCounts } = make();
    const r = await svc.summary({ nodeId: 'n1', from, to });
    expect(r.devices.map((d) => d.id)).toEqual(['a']);
    expect(r).toMatchObject({ pct: 75, expectedSlots: 120 });
    expect(analogTagCounts).toHaveBeenCalledWith('s1');
    await svc.summary({ nodeId: 'n1', from, to });
    expect(subtreeDevices).toHaveBeenCalledTimes(1);
    await svc.summary({ nodeId: 'n2', from, to });
    expect(subtreeDevices).toHaveBeenCalledTimes(2);
  });

  it('nodeId with no devices gives pct null with a reason, without querying', async () => {
    const { svc, subtreeDevices, dataHealth } = make();
    subtreeDevices.mockResolvedValue({ siteId: 's1', deviceIds: [] });
    const r = await svc.summary({ nodeId: 'n1', from, to });
    expect(r.pct).toBeNull();
    expect(r.reason).toMatch(/no devices/);
    expect(dataHealth).not.toHaveBeenCalled();
  });
});
