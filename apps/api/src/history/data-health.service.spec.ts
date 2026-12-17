import { DataHealthService, minutesInRange } from './data-health.service';
import { healthWindows, HealthDevice } from './data-health-window';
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
      collectorStatus: jest.fn().mockResolvedValue(null),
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
  const NOW = to.getTime();
  const MIN = 60_000;
  /** Collector first started `ago` minutes before now; connected unless `stale`. */
  const collector = (ago: number, ageSeconds = 5) => ({
    firstStartedAt: new Date(NOW - ago * MIN),
    ageSeconds,
  });
  const run = (
    devices: HealthDevice[],
    over: { collector?: ReturnType<typeof collector> | null; now?: number } = {},
  ) =>
    healthWindows({
      from,
      to,
      now: over.now ?? NOW,
      devices,
      collector: over.collector === undefined ? collector(1000) : over.collector,
      processStartedAt: NOW - 1000 * MIN,
    });
  const one = (d: HealthDevice, over = {}) => run([d], over).byDevice.get(d.id)!;
  const M = (minutes: number) => ({ minutes, collecting: false, noData: false });
  const C = (minutes = 0) => ({ minutes, collecting: true, noData: false });

  it('fresh start: nobody has reported, collector started 2 min ago -> collecting', () => {
    expect(one({ id: 'a', goodSlots: 0 }, { collector: collector(2) })).toEqual(C());
  });
  it('14 min after the collector first started: still collecting; 15 min: "no data" (full window, 0 %)', () => {
    expect(one({ id: 'a', goodSlots: 0 }, { collector: collector(14) })).toEqual(C());
    const r = run([{ id: 'a', goodSlots: 0 }], { collector: collector(15) });
    expect(r.byDevice.get('a')).toEqual({ minutes: 60, collecting: false, noData: true });
    expect(r.noData?.since.getTime()).toBe(NOW - 15 * MIN);
  });
  it('cause: a fresh heartbeat = meters not replying; a stale or missing heartbeat = collector not connected', () => {
    const dev = [{ id: 'a', goodSlots: 0 }];
    expect(run(dev, { collector: collector(30, 10) }).noData?.cause).toBe('no_meter_replies');
    expect(run(dev, { collector: collector(30, 61) }).noData?.cause).toBe(
      'collector_not_connected',
    );
    // no heartbeat row ever: the wait starts at the process start (here 1000 min ago)
    const none = run(dev, { collector: null });
    expect(none.noData?.cause).toBe('collector_not_connected');
    expect(none.noData?.since.getTime()).toBe(NOW - 1000 * MIN);
  });
  it('"since" is the collector first start, or the meter enabled_at if that is later', () => {
    const r = run([{ id: 'a', goodSlots: 0, enabledAt: new Date(NOW - 20 * MIN) }], {
      collector: collector(300),
    });
    expect(r.noData?.since.getTime()).toBe(NOW - 20 * MIN);
    const early = run([{ id: 'a', goodSlots: 0, enabledAt: new Date(NOW - 400 * MIN) }], {
      collector: collector(300),
    });
    expect(early.noData?.since.getTime()).toBe(NOW - 300 * MIN);
  });
  it('a past window that ends before collection started stays "collecting"', () => {
    const r = run([{ id: 'a', goodSlots: 0 }], {
      now: NOW + 86_400_000,
      collector: collector(-60 * 24),
    });
    expect(r.byDevice.get('a')).toEqual(C());
    expect(r.noData).toBeNull();
  });
  it('under 10 minutes of history -> collecting; 10 or more -> measured over that time only', () => {
    expect(one({ id: 'a', first: at(55), goodSlots: 5 })).toEqual(C());
    expect(one({ id: 'a', first: at(50), goodSlots: 10 })).toEqual(M(10));
    expect(one({ id: 'a', first: at(30), goodSlots: 30 })).toEqual(M(30));
  });
  it('first reading before the window leaves the full window', () => {
    expect(one({ id: 'a', first: at(-500), goodSlots: 60 })).toEqual(M(60));
  });
  it('a meter that never reported while others have: measured over the full window (0 %) once its grace is over', () => {
    const r = run([
      { id: 'old', first: at(-500), goodSlots: 60 },
      { id: 'never', goodSlots: 0, enabledAt: new Date(NOW - 600 * MIN) },
    ]);
    expect(r.byDevice.get('never')).toEqual(M(60));
    expect(r.noData).toBeNull();
  });
  it('a meter with no enabled_at (older device) that never reported counts at once, as before', () => {
    const r = run([
      { id: 'old', first: at(-500), goodSlots: 60 },
      { id: 'never', goodSlots: 0 },
    ]);
    expect(r.byDevice.get('never')).toEqual(M(60));
  });
  it('a newly enabled meter: collecting for 15 minutes (owner answer 41), then it counts as missing', () => {
    const base = { id: 'new', goodSlots: 0 };
    const mature = { id: 'old', first: at(-500), goodSlots: 60 };
    const at14 = run([mature, { ...base, enabledAt: new Date(NOW - 14 * MIN) }]);
    expect(at14.byDevice.get('new')).toEqual(C());
    const at15 = run([mature, { ...base, enabledAt: new Date(NOW - 15 * MIN) }]);
    expect(at15.byDevice.get('new')).toEqual(M(60));
  });
  it('a newly enabled meter that sends only bad readings is still collecting inside the 15 minutes', () => {
    const mature = { id: 'old', first: at(-500), goodSlots: 60 };
    const bad = { id: 'new', first: at(48), goodSlots: 0, enabledAt: new Date(NOW - 12 * MIN) };
    expect(run([mature, bad]).byDevice.get('new')).toEqual(C(12));
  });
  it('the grace ends at the first good reading, even before 15 minutes', () => {
    const mature = { id: 'old', first: at(-500), goodSlots: 60 };
    const good = { id: 'new', first: at(40), goodSlots: 12, enabledAt: new Date(NOW - 20 * MIN) };
    expect(run([mature, good]).byDevice.get('new')).toEqual(M(20));
    const early = { id: 'new', first: at(52), goodSlots: 3, enabledAt: new Date(NOW - 8 * MIN) };
    // 8 minutes of history and a good reading: the 10-minute minimum still holds it back
    expect(run([mature, early]).byDevice.get('new')).toEqual(C(8));
  });
  it('a newly added meter is collecting on its own even when the site is old', () => {
    expect(
      run([
        { id: 'old', first: at(-500), goodSlots: 60 },
        { id: 'new', first: at(58), goodSlots: 2 },
      ]).byDevice.get('new'),
    ).toEqual(C(2));
  });
  it('a window shorter than 10 minutes needs only its own length', () => {
    const short = new Date(from.getTime() + 5 * MIN);
    const r = healthWindows({
      from,
      to: short,
      now: short.getTime(),
      devices: [{ id: 'a', first: at(-5), goodSlots: 5 }],
      collector: collector(1000),
    });
    expect(r.byDevice.get('a')).toEqual(M(5));
  });

  const make = (
    firsts: Record<string, Date>,
    good: Record<string, number>,
    status: { first: Date; age: number } | null = null,
  ) => {
    const repo = {
      analogTagCounts: jest.fn().mockResolvedValue([{ device_id: 'a', tags: 1, enabled_at: null }]),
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
      collectorStatus: jest
        .fn()
        .mockResolvedValue(
          status ? { first_started_at: status.first, beat_age_s: status.age } : null,
        ),
    } as unknown as HistoryRepository;
    const svc = new DataHealthService(repo, {} as unknown as HierarchyService);
    svc.now = () => NOW;
    return svc;
  };

  it('fresh start: pct null and collecting; the meter has no percentage either', async () => {
    const r = await make({}, {}, { first: new Date(NOW - 2 * MIN), age: 3 }).summary({ from, to });
    expect(r).toMatchObject({ pct: null, collecting: true, expectedSlots: 0 });
    expect(r.noData).toBeUndefined();
    expect(r.devices[0]).toMatchObject({ id: 'a', pct: null, collecting: true });
  });
  it('15 min with no reading, collector beating: "no data" since its first start, meters not replying', async () => {
    const first = new Date(NOW - 20 * MIN);
    const r = await make({}, {}, { first, age: 4 }).summary({ from, to });
    expect(r).toMatchObject({ pct: null, expectedSlots: 0 });
    expect(r.collecting).toBeUndefined();
    expect(r.noData).toEqual({
      since: first.toISOString(),
      cause: 'no_meter_replies',
      message: 'Collector running, no meter replies (RS-485/gateway/setup)',
    });
    expect(r.devices[0]).toMatchObject({ pct: null, noData: true });
  });
  it('15 min with no reading and no heartbeat: "Collector not connected (PC/network)"', async () => {
    const r = await make({}, {}, { first: new Date(NOW - 20 * MIN), age: 600 }).summary({
      from,
      to,
    });
    expect(r.noData).toMatchObject({
      cause: 'collector_not_connected',
      message: 'Collector not connected (PC/network)',
    });
  });
  it('partial first hour: 30 good of 30 collected minutes is 100 %, not 50 %', async () => {
    const r = await make({ a: at(30) }, { a: 30 }).summary({ from, to });
    expect(r).toMatchObject({ pct: 100, goodSlots: 30, expectedSlots: 30 });
    expect(r.collecting).toBeUndefined();
    expect(r.noData).toBeUndefined();
  });
  it('the minute in progress is not counted as missing (a healthy site reads 100 %, not 98 %)', async () => {
    const midMinute = new Date(to.getTime() + 30_000);
    const r = await make({ a: at(-4000) }, { a: 60 }).summary({ from, to: midMinute });
    expect(r).toMatchObject({ pct: 100, goodSlots: 60, expectedSlots: 60 });
  });
  it('real outage after collecting for days: health falls and it is not "collecting" or "no data"', async () => {
    const r = await make({ a: at(-4000) }, { a: 20 }).summary({ from, to });
    expect(r).toMatchObject({ pct: 33.33, goodSlots: 20, expectedSlots: 60 });
    expect(r.collecting).toBeUndefined();
    expect(r.noData).toBeUndefined();
  });
});
