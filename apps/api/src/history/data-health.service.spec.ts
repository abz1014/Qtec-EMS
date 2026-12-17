import { DataHealthService, minutesInRange } from './data-health.service';
import { deviceWindow } from './data-health-window';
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
    const firstAnalogSamples = jest.fn().mockResolvedValue([
      { device_id: 'a', first_bucket: new Date('2025-03-01T00:00:00Z') },
      { device_id: 'b', first_bucket: new Date('2025-03-01T00:00:00Z') },
    ]);
    const listDevices = jest.fn().mockResolvedValue([]);
    const repo = {
      analogTagCounts,
      dataHealth,
      firstAnalogSamples,
      listDevices,
    } as unknown as HistoryRepository;
    const subtreeDevices = jest.fn().mockResolvedValue({ siteId: 's1', deviceIds: ['a'] });
    const svc = new DataHealthService(repo, { subtreeDevices } as unknown as HierarchyService);
    let now = 1_000;
    svc.now = () => now;
    return {
      svc,
      subtreeDevices,
      analogTagCounts,
      dataHealth,
      firstAnalogSamples,
      tick: (ms: number) => (now += ms),
    };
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

describe('data health starts at the first reading', () => {
  const from = new Date('2025-03-10T00:00:00Z');
  const to = new Date('2025-03-10T01:00:00Z');
  const at = (m: number) => new Date(from.getTime() + m * 60_000);
  const win = (first: Date | null | undefined, siteFirst: Date | null) =>
    deviceWindow(from, to, first, siteFirst);
  const M = (minutes: number) => ({ minutes, collecting: false });
  const C = (minutes = 0) => ({ minutes, collecting: true });

  it('fresh start: nobody has reported -> collecting for everyone', () => {
    expect(win(null, null)).toEqual(C());
  });
  it('under 10 minutes of history -> collecting; 10 or more -> measured over that time only', () => {
    expect(win(at(55), at(55))).toEqual(C());
    expect(win(at(50), at(50))).toEqual(M(10));
    expect(win(at(30), at(30))).toEqual(M(30));
  });
  it('first reading before the window leaves the full window', () => {
    expect(win(at(-500), at(-500))).toEqual(M(60));
  });
  it('a meter that never reported while others have is measured over the full window (0 %)', () => {
    expect(win(undefined, at(-500))).toEqual(M(60));
  });
  it('a newly added meter is collecting on its own even when the site is old', () => {
    expect(win(at(58), at(-500))).toEqual(C(2));
  });
  it('a window shorter than 10 minutes needs only its own length', () => {
    const short = new Date(from.getTime() + 5 * 60_000);
    expect(deviceWindow(from, short, at(-5), at(-5))).toEqual(M(5));
  });

  const make = (firsts: Record<string, Date>, good: Record<string, number>) => {
    const repo = {
      analogTagCounts: jest.fn().mockResolvedValue([{ device_id: 'a', tags: 1 }]),
      listDevices: jest.fn().mockResolvedValue([]),
      dataHealth: jest.fn().mockResolvedValue(
        Object.entries(good).map(([device_id, g]) => ({
          device_id,
          good_slots: g,
          last_good: null,
        })),
      ),
      firstAnalogSamples: jest
        .fn()
        .mockResolvedValue(
          Object.entries(firsts).map(([device_id, first_bucket]) => ({ device_id, first_bucket })),
        ),
    } as unknown as HistoryRepository;
    return new DataHealthService(repo, {} as unknown as HierarchyService);
  };

  it('fresh start: pct null and collecting, no scary 0 %; the meter has no percentage either', async () => {
    const r = await make({}, {}).summary({ from, to });
    expect(r).toMatchObject({ pct: null, collecting: true, expectedSlots: 0 });
    expect(r.devices[0]).toMatchObject({ id: 'a', pct: null, collecting: true });
  });
  it('partial first hour: 30 good of 30 collected minutes is 100 %, not 50 %', async () => {
    const r = await make({ a: at(30) }, { a: 30 }).summary({ from, to });
    expect(r).toMatchObject({ pct: 100, goodSlots: 30, expectedSlots: 30 });
    expect(r.collecting).toBeUndefined();
  });
  it('the minute in progress is not counted as missing (a healthy site reads 100 %, not 98 %)', async () => {
    const midMinute = new Date(to.getTime() + 30_000);
    const r = await make({ a: at(-4000) }, { a: 60 }).summary({ from, to: midMinute });
    expect(r).toMatchObject({ pct: 100, goodSlots: 60, expectedSlots: 60 });
  });
  it('real outage after collecting for days: health falls and it is not "collecting"', async () => {
    const r = await make({ a: at(-4000) }, { a: 20 }).summary({ from, to });
    expect(r).toMatchObject({ pct: 33.33, goodSlots: 20, expectedSlots: 60 });
    expect(r.collecting).toBeUndefined();
  });
});
