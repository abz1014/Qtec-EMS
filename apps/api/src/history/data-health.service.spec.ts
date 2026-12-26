import { UnsupportedMeterReplacementRepository } from '../app-db/meter-replacement.repositories';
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
      lastGoodReadings: jest.fn().mockResolvedValue([
        { device_id: 'a', last_bucket: new Date('2025-03-10T00:59:00Z') },
        { device_id: 'b', last_bucket: new Date('2025-03-10T00:59:00Z') },
      ]),
      collectorStatus: jest.fn().mockResolvedValue({
        db_now: to,
        first_started_at: new Date('2025-01-01T00:00:00Z'),
        beat_age_s: 5,
      }),
    } as unknown as HistoryRepository;
    const subtreeDevices = jest.fn().mockResolvedValue({ siteId: 's1', deviceIds: ['a'] });
    const svc = new DataHealthService(
      repo,
      { subtreeDevices } as unknown as HierarchyService,
      new UnsupportedMeterReplacementRepository(),
    );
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
  const MIN = 60_000;
  const NOW = to.getTime();
  /** Collector first started `ago` minutes before now; connected unless `age` is over 60 s. */
  const collector = (ago: number, ageSeconds = 5) => ({
    firstStartedAt: new Date(NOW - ago * MIN),
    ageSeconds,
  });
  const run = (
    devices: HealthDevice[],
    over: { collector?: ReturnType<typeof collector> | null; now?: number; to?: Date } = {},
  ) =>
    healthWindows({
      from,
      to: over.to ?? to,
      now: over.now ?? NOW,
      devices,
      collector: over.collector === undefined ? collector(1000) : over.collector,
      processStartedAt: NOW - 1000 * MIN,
    });
  const one = (d: HealthDevice, over = {}) => run([d], over).byDevice.get(d.id)!;
  const M = (minutes: number) => ({ minutes, collecting: false, noData: null });
  const C = (minutes = 0) => ({ minutes, collecting: true, noData: null });
  const ND = (minutes: number, sinceMin: number, cause = 'no_meter_replies') => ({
    minutes,
    collecting: false,
    noData: { since: new Date(NOW - sinceMin * MIN), cause },
  });
  const old = { id: 'old', first: at(-5000), lastGood: at(59), goodSlots: 60 };

  it('fresh start: nobody has reported, collector started 2 min ago -> collecting', () => {
    expect(one({ id: 'a', goodSlots: 0 }, { collector: collector(2) })).toEqual(C());
  });
  it('14 min after the collector first started: still collecting; 15 min: "no data" (0 %, unscored)', () => {
    expect(one({ id: 'a', goodSlots: 0 }, { collector: collector(14) })).toEqual(C());
    const r = run([{ id: 'a', goodSlots: 0 }], { collector: collector(15) });
    expect(r.byDevice.get('a')).toEqual(ND(60, 15));
    expect(r.siteNeverReported).toBe(true);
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
  it('"since" is the collector first start, or the meter enabled_at if that is later (earliest in scope)', () => {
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
  it('a past report period on a site that never reported is not "no data" (the same live rule as the other path)', () => {
    const past = new Date(NOW - 3 * 3_600_000);
    const r = run([{ id: 'a', goodSlots: 0 }], { to: past, collector: collector(5000) });
    expect(r.byDevice.get('a')).toEqual(C());
    expect(r.noData).toBeNull();
  });
  it('enabled_at after the window end: nothing to measure yet (collecting)', () => {
    const d = {
      id: 'a',
      first: at(-500),
      lastGood: at(-200),
      goodSlots: 0,
      enabledAt: new Date(NOW + MIN * 600),
    };
    expect(run([old, d]).byDevice.get('a')).toMatchObject({ collecting: true, noData: null });
  });
  it('under 10 minutes of history -> collecting; 10 or more -> measured over that time only', () => {
    expect(one({ id: 'a', first: at(55), lastGood: at(59), goodSlots: 5 })).toEqual(C());
    expect(one({ id: 'a', first: at(50), lastGood: at(59), goodSlots: 10 })).toEqual(M(10));
    expect(one({ id: 'a', first: at(30), lastGood: at(59), goodSlots: 30 })).toEqual(M(30));
  });
  it('first reading before the window leaves the full window', () => {
    expect(one({ id: 'a', first: at(-500), lastGood: at(59), goodSlots: 60 })).toEqual(M(60));
  });
  it('a newly added meter that never reports on a mature site: measured only from its enabled_at (M1)', () => {
    const r = run([old, { id: 'never', goodSlots: 0, enabledAt: new Date(NOW - 40 * MIN) }]);
    expect(r.byDevice.get('never')).toEqual(ND(40, 40));
    expect(r.siteNeverReported).toBe(false);
    expect(r.noData).toBeNull();
  });
  it('a meter with no enabled_at (older device) that never reported counts the whole window, as before', () => {
    const r = run([old, { id: 'never', goodSlots: 0 }]);
    expect(r.byDevice.get('never')).toMatchObject({ minutes: 60, collecting: false });
  });
  it('a meter switched off and on again is measured from its enabled_at, not over its off-time (M1)', () => {
    const back = {
      id: 'back',
      first: at(-5000),
      lastGood: at(59),
      goodSlots: 30,
      enabledAt: new Date(NOW - 30 * MIN),
    };
    expect(run([old, back]).byDevice.get('back')).toEqual(M(30));
    // no reading since it came back, 20 minutes later: it counts missing from its enabled_at only
    const late = { ...back, lastGood: at(-200), goodSlots: 0, enabledAt: new Date(NOW - 20 * MIN) };
    expect(run([old, late]).byDevice.get('back')).toMatchObject({ minutes: 20, collecting: false });
  });
  it('a newly enabled meter: collecting for 15 minutes (owner answer 41), then it counts as missing', () => {
    const base = { id: 'new', goodSlots: 0 };
    const at14 = run([old, { ...base, enabledAt: new Date(NOW - 14 * MIN) }]);
    expect(at14.byDevice.get('new')).toEqual(C());
    const at15 = run([old, { ...base, enabledAt: new Date(NOW - 15 * MIN) }]);
    expect(at15.byDevice.get('new')).toEqual(ND(15, 15));
  });
  it('a newly enabled meter that sends only bad readings is still collecting inside the 15 minutes', () => {
    const bad = { id: 'new', first: at(48), goodSlots: 0, enabledAt: new Date(NOW - 12 * MIN) };
    expect(run([old, bad]).byDevice.get('new')).toEqual(C(12));
  });
  it('the grace ends at the first good reading, even before 15 minutes', () => {
    const good = {
      id: 'new',
      first: at(40),
      lastGood: at(59),
      goodSlots: 12,
      enabledAt: new Date(NOW - 20 * MIN),
    };
    expect(run([old, good]).byDevice.get('new')).toEqual(M(20));
    const early = {
      id: 'new',
      first: at(52),
      lastGood: at(59),
      goodSlots: 3,
      enabledAt: new Date(NOW - 8 * MIN),
    };
    // 8 minutes of history and a good reading: the 10-minute minimum still holds it back
    expect(run([old, early]).byDevice.get('new')).toEqual(C(8));
  });
  it('a newly added meter is collecting on its own even when the site is old', () => {
    expect(
      run([old, { id: 'new', first: at(58), lastGood: at(59), goodSlots: 2 }]).byDevice.get('new'),
    ).toEqual(C(2));
  });
  it('a window shorter than 10 minutes needs only its own length', () => {
    const short = new Date(from.getTime() + 5 * MIN);
    const r = healthWindows({
      from,
      to: short,
      now: short.getTime(),
      devices: [{ id: 'a', first: at(-5), lastGood: at(4), goodSlots: 5 }],
      collector: collector(1000),
    });
    expect(r.byDevice.get('a')).toEqual(M(5));
  });

  describe('a working meter or site that stops (owner: "yes show it")', () => {
    it('a meter with no good reading for over 15 minutes: no data since its last reading, still scored', () => {
      const stopped = { id: 's', first: at(-5000), lastGood: at(40), goodSlots: 40 };
      const r = run([old, stopped]);
      expect(r.byDevice.get('s')).toEqual(ND(60, 20));
      expect(r.byDevice.get('old')).toEqual(M(60));
      expect(r.noData).toBeNull(); // the other meter is fine: only the meter shows it
    });
    it('15 minutes or less: not yet', () => {
      expect(one({ id: 's', first: at(-5000), lastGood: at(45), goodSlots: 45 })).toEqual(M(60));
    });
    it('every meter stopped: the site has no data too, since the latest last reading, with the cause', () => {
      const a = { id: 'a', first: at(-5000), lastGood: at(40), goodSlots: 40 };
      const b = { id: 'b', first: at(-5000), lastGood: at(30), goodSlots: 30 };
      const r = run([a, b], { collector: collector(5000, 600) });
      expect(r.noData).toEqual({ since: at(40), cause: 'collector_not_connected' });
      expect(r.siteNeverReported).toBe(false);
    });
    it('the site view and a node view of the same meters agree', () => {
      const a = { id: 'a', first: at(-5000), lastGood: at(40), goodSlots: 40 };
      const b = { id: 'b', first: at(-5000), lastGood: at(59), goodSlots: 60 };
      const site = run([a, b]);
      const node = run([a]);
      expect(site.byDevice.get('a')).toEqual(node.byDevice.get('a'));
      expect(node.noData).not.toBeNull();
      expect(site.noData).toBeNull();
    });
    it('only a live window is judged: a past report period is not "no data"', () => {
      const past = new Date(NOW - 3 * 3_600_000);
      const r = run([{ id: 's', first: at(-5000), lastGood: at(-200), goodSlots: 0 }], {
        to: past,
      });
      expect(r.byDevice.get('s')!.noData).toBeNull();
    });
    it('a meter that only ever sent bad readings is no data once its wait is over', () => {
      const r = run([old, { id: 'bad', first: at(-5000), goodSlots: 0 }]);
      expect(r.byDevice.get('bad')!.noData).not.toBeNull();
    });
  });

  describe('30-day horizon (owner answer B1)', () => {
    const DAY = 86_400_000;
    const ago = (ms: number) => new Date(NOW - ms);
    const stoppedFor = (ms: number) => ({
      id: 's',
      first: ago(90 * DAY),
      lastGood: ago(ms),
      goodSlots: 0,
    });
    it('exactly 30 days still quotes the time; a minute more does not (meter and scope)', () => {
      const at30 = run([stoppedFor(30 * DAY)]);
      expect(at30.byDevice.get('s')!.noData).toEqual({
        since: ago(30 * DAY),
        cause: 'no_meter_replies',
      });
      expect(at30.noData!.overLookback).toBeUndefined();
      const over = run([stoppedFor(30 * DAY + MIN)]);
      expect(over.byDevice.get('s')!.noData!.overLookback).toBe(true);
      expect(over.noData!.overLookback).toBe(true);
    });
    it('nothing stored and history older than 30 days: nothing in the last 30 days', () => {
      const r = run([{ id: 's', first: ago(90 * DAY), goodSlots: 0 }]);
      expect(r.noData).toMatchObject({ overLookback: true });
    });
    it('a re-enabled meter with no reading since keeps the verdict of its stored value', () => {
      const back = { ...stoppedFor(60 * DAY), enabledAt: ago(20 * MIN) };
      expect(run([old, back]).byDevice.get('s')!.noData!.overLookback).toBe(true);
      // within the 15-minute grace it is still collecting
      const grace = { ...back, enabledAt: ago(5 * MIN) };
      expect(run([old, grace]).byDevice.get('s')!.noData).toBeNull();
    });
    it('a never-reported meter: the wait time while it is under 30 days, the horizon text after', () => {
      const dev = [{ id: 'n', goodSlots: 0 }];
      expect(run(dev, { collector: collector(100) }).noData!.overLookback).toBeUndefined();
      expect(run(dev, { collector: collector(31 * 24 * 60) }).noData!.overLookback).toBe(true);
    });
    it('one meter lost for long and one lost for an hour: the scope quotes the recent time', () => {
      const r = run([
        { id: 'a', first: ago(90 * DAY), goodSlots: 0 },
        { id: 'b', first: ago(90 * DAY), lastGood: ago(60 * MIN), goodSlots: 0 },
      ]);
      expect(r.noData).toEqual({ since: ago(60 * MIN), cause: 'no_meter_replies' });
    });
  });

  it('the newer of the stored time and the time seen in the window is the last good reading', async () => {
    const since = async (stored: Date, inWindow: Date) => {
      const svc = make({ a: at(-5000) }, { a: 1 }, { first: at(-5000), age: 4 }, { a: stored });
      (svc.mocks as unknown as Record<string, unknown>).dataHealth = jest
        .fn()
        .mockResolvedValue([{ device_id: 'a', good_slots: 1, last_good: inWindow }]);
      return (await svc.summary({ from, to })).devices[0]!.noData?.since;
    };
    expect(await since(at(30), at(10))).toBe(at(30).toISOString());
    expect(await since(at(10), at(30))).toBe(at(30).toISOString());
  });

  const make = (
    firsts: Record<string, Date>,
    good: Record<string, number>,
    status: { first: Date; age: number } | null = null,
    lasts: Record<string, Date> = {},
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
      lastGoodReadings: jest
        .fn()
        .mockResolvedValue(
          Object.entries(lasts).map(([device_id, last_bucket]) => ({ device_id, last_bucket })),
        ),
      collectorStatus: jest.fn().mockResolvedValue({
        db_now: new Date(NOW),
        first_started_at: status ? status.first : null,
        beat_age_s: status ? status.age : null,
      }),
    } as unknown as HistoryRepository;
    const svc = new DataHealthService(
      repo,
      {} as unknown as HierarchyService,
      new UnsupportedMeterReplacementRepository(),
    );
    svc.now = () => NOW;
    return Object.assign(svc, { mocks: repo });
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
    const nd = {
      since: first.toISOString(),
      cause: 'no_meter_replies',
      message: 'Collector running, no meter replies (RS-485/gateway/setup)',
    };
    expect(r.noData).toEqual(nd);
    expect(r.devices[0]).toMatchObject({ pct: null, noData: nd });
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
  it('a working site that stops for 15 min: the real (lowered) percentage plus "no data since" and the cause', async () => {
    const last = at(40);
    const r = await make(
      { a: at(-4000) },
      { a: 40 },
      { first: new Date(NOW - 5000 * MIN), age: 5 },
      { a: last },
    ).summary({ from, to });
    expect(r).toMatchObject({ pct: 66.67, goodSlots: 40, expectedSlots: 60 });
    expect(r.collecting).toBeUndefined();
    expect(r.noData).toEqual({
      since: last.toISOString(),
      cause: 'no_meter_replies',
      message: 'Collector running, no meter replies (RS-485/gateway/setup)',
    });
    expect(r.devices[0]).toMatchObject({ pct: 66.67, noData: { since: last.toISOString() } });
  });
  it('partial first hour: 30 good of 30 collected minutes is 100 %, not 50 %', async () => {
    const r = await make({ a: at(30) }, { a: 30 }, null, { a: at(59) }).summary({ from, to });
    expect(r).toMatchObject({ pct: 100, goodSlots: 30, expectedSlots: 30 });
    expect(r.collecting).toBeUndefined();
    expect(r.noData).toBeUndefined();
  });
  it('the minute in progress is not counted as missing (a healthy site reads 100 %, not 98 %)', async () => {
    const midMinute = new Date(to.getTime() + 30_000);
    const r = await make({ a: at(-4000) }, { a: 60 }, null, { a: at(59) }).summary({
      from,
      to: midMinute,
    });
    expect(r).toMatchObject({ pct: 100, goodSlots: 60, expectedSlots: 60 });
  });
  it('a real outage inside the last 15 minutes lowers health without "no data" yet', async () => {
    const r = await make({ a: at(-4000) }, { a: 50 }, null, { a: at(50) }).summary({ from, to });
    expect(r).toMatchObject({ pct: 83.33, goodSlots: 50, expectedSlots: 60 });
    expect(r.noData).toBeUndefined();
  });

  it('a meter enabled after the window end has nothing expected: pct null, never 0 %', async () => {
    const svc = make(
      { a: at(-4000) },
      {},
      { first: new Date(NOW - 5000 * MIN), age: 5 },
      { a: at(-200) },
    );
    const repo = svc.mocks as unknown as Record<string, jest.Mock>;
    repo.analogTagCounts = jest
      .fn()
      .mockResolvedValue([
        { device_id: 'a', tags: 1, enabled_at: new Date(to.getTime() + 24 * 3_600_000) },
      ]);
    const r = await svc.summary({ from, to });
    expect(r.devices[0]).toMatchObject({ id: 'a', pct: null });
    expect(r).toMatchObject({ pct: null, expectedSlots: 0 });
    // the per-meter start reached the query, so older history is not counted for it
    expect((repo.dataHealth as jest.Mock).mock.calls[0]![3]).toBeInstanceOf(Map);
  });

  it('a retired meter that is still measured does not hide "no data" for the live meters (L2)', async () => {
    const svc = make({}, {}, { first: new Date(NOW - 20 * MIN), age: 4 });
    const repo = svc.mocks as unknown as Record<string, jest.Mock>;
    repo.listDevices = jest
      .fn()
      .mockResolvedValue([{ id: 'r', enabled: false, retired_at: at(30) }]);
    repo.listTags = jest.fn().mockResolvedValue([{ is_counter: false }]);
    repo.dataHealth = jest
      .fn()
      .mockImplementation(async (ids: string[]) =>
        ids.includes('r') ? [{ device_id: 'r', good_slots: 30, last_good: at(29) }] : [],
      );
    const hierarchy = {
      listSites: jest.fn().mockResolvedValue([{ id: 's1' }]),
      get: jest
        .fn()
        .mockResolvedValue({ retired: [{ id: 'r', enabled: false, retiredAt: at(30) }] }),
    };
    (svc as unknown as { hierarchy: unknown }).hierarchy = hierarchy;
    const r = await svc.summary({ from, to });
    expect(r.pct).toBe(100); // the retired meter's own 30 good of 30 minutes
    expect(r.noData).toMatchObject({ cause: 'no_meter_replies' });
    expect(r.devices.find((d) => d.id === 'a')).toMatchObject({ pct: null });
    expect(r.collecting).toBeUndefined();
  });
});
