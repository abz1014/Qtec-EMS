import { NotFoundException } from '@nestjs/common';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import { UnsupportedTariffVersionRepository } from '../app-db/tariff-version.repositories';
import { TariffVersionsService } from './tariff-versions.service';
import {
  CostService,
  costBucketState,
  pickDemandKw,
  toKw,
  type CostBucketInfo,
} from './cost.service';

describe('toKw', () => {
  it('converts W, kW, MW; no unit is kW; others are null', () => {
    expect(toKw(1500, 'W')).toBe(1.5);
    expect(toKw(2, 'kW')).toBe(2);
    expect(toKw(2, 'MW')).toBe(2000);
    expect(toKw(7, null)).toBe(7);
    expect(toKw(7, 'kVA')).toBeNull();
  });
});

describe('pickDemandKw', () => {
  it('prefers p_dmd_present, then p_dmd_peak, then p_total', () => {
    const e = [
      { key: 'p_total', unit: 'kW', max: 3 },
      { key: 'p_dmd_peak', unit: 'kW', max: 2 },
      { key: 'p_dmd_present', unit: 'kW', max: 1 },
    ];
    expect(pickDemandKw(e).kw).toBe(1);
    expect(pickDemandKw(e.slice(0, 2)).kw).toBe(2);
    expect(pickDemandKw(e.slice(0, 1)).kw).toBe(3);
  });
  it('skips a key without a maximum', () => {
    expect(
      pickDemandKw([
        { key: 'p_dmd_present', unit: 'kW', max: null },
        { key: 'p_dmd_peak', unit: 'W', max: 4000 },
      ]).kw,
    ).toBe(4);
  });
  it('an unsupported unit falls through to the next key and is reported', () => {
    const r = pickDemandKw([
      { key: 'p_dmd_present', unit: 'kVA', max: 9 },
      { key: 'p_total', unit: 'W', max: 2000 },
    ]);
    expect(r.kw).toBe(2);
    expect(r.badUnits).toHaveLength(1);
  });
  it('nothing usable gives null', () => {
    expect(pickDemandKw([]).kw).toBeNull();
  });
});

describe('costBucketState (C-7 follow-up)', () => {
  const H = 3_600_000;
  const T10 = Date.UTC(2026, 0, 1, 5, 0); // 10:00 site time
  const NOW = T10 + 48 * H;
  const bucket = (t: number, over: Partial<CostBucketInfo> = {}): CostBucketInfo => ({
    ts: new Date(t).toISOString(),
    nGap: 0,
    nReset: 0,
    minutes: 60,
    expectedMinutes: 60,
    complete: true,
    ...over,
  });

  it('skips the hour that holds an off-hour start (never counted by the cost)', () => {
    // SQL clips expected to 30 minutes, so it reports complete=false for a full hour of data
    const b = bucket(T10, { expectedMinutes: 30, complete: false });
    expect(costBucketState(b, T10 + 30 * 60_000, T10 + 5 * H, NOW)).toEqual({
      counted: false,
      complete: true,
    });
  });

  it('counts the first whole hour after an off-hour start', () => {
    expect(costBucketState(bucket(T10 + H), T10 + 30 * 60_000, T10 + 5 * H, NOW).counted).toBe(
      true,
    );
  });

  it('an on-hour start keeps its first hour and its SQL completeness', () => {
    expect(costBucketState(bucket(T10), T10, T10 + 5 * H, NOW)).toEqual({
      counted: true,
      complete: true,
    });
    expect(
      costBucketState(bucket(T10, { complete: false, minutes: 40 }), T10, T10 + 5 * H, NOW),
    ).toEqual({ counted: true, complete: false });
  });

  it('a real gap inside the window stays incomplete', () => {
    const b = bucket(T10 + 2 * H, { minutes: 45, complete: false });
    expect(costBucketState(b, T10 + 30 * 60_000, T10 + 5 * H, NOW).complete).toBe(false);
  });

  it('the hour that holds an off-hour end is judged against the whole hour', () => {
    const to = T10 + 5 * H + 30 * 60_000;
    const last = T10 + 5 * H;
    const ok = bucket(last, { expectedMinutes: 30, complete: false });
    expect(costBucketState(ok, T10, to, NOW)).toEqual({ counted: true, complete: true });
    const gap = bucket(last, { expectedMinutes: 30, complete: false, minutes: 45 });
    expect(costBucketState(gap, T10, to, NOW).complete).toBe(false);
    const gapFlag = bucket(last, { expectedMinutes: 30, complete: false, nGap: 1 });
    expect(costBucketState(gapFlag, T10, to, NOW).complete).toBe(false);
  });

  it('an hour still in progress is counted and never flagged, even with minutes missing', () => {
    const now = T10 + 2 * H + 20 * 60_000; // 12:20, the 12:00 hour is running
    const running = bucket(T10 + 2 * H, { minutes: 15, expectedMinutes: 20, complete: false });
    expect(costBucketState(running, T10, T10 + 5 * H, now)).toEqual({
      counted: true,
      complete: true,
    });
    // the hour before it is finished: a real gap there still warns
    const done = bucket(T10 + H, { minutes: 50, complete: false });
    expect(costBucketState(done, T10, T10 + 5 * H, now).complete).toBe(false);
  });

  it('ignores a bucket at or after the end', () => {
    expect(costBucketState(bucket(T10 + 5 * H), T10, T10 + 5 * H, NOW).counted).toBe(false);
  });
});

describe('CostService: B-2 partial total', () => {
  const T0 = Date.parse('2026-12-01T00:00:00+05:00');
  const bucket = (wh: string | null) => ({
    ts: new Date(T0).toISOString(),
    energy: wh,
    energyKwh: wh === null ? undefined : Number(wh) / 1000,
    nOk: 60,
    nGap: 0,
    nReset: 0,
    minutes: 60,
    expectedMinutes: 60,
    complete: true,
  });
  const node = (
    id: string,
    parentId: string | null,
    kind: string,
    name: string,
    deviceId: string | null,
  ) => ({
    id,
    parentId,
    kind,
    name,
    deviceId,
    isTotal: false,
  });
  /** `over`: what the energy service says about a meter (its reason, its minutes), by device id. */
  const calls: { reasons: string[][] } = { reasons: [] };
  let starts: Record<string, number> = {};
  const make = (
    over: Record<
      string,
      { reason?: string; minutes?: number; throws?: string; warns?: string; hours?: number[] }
    > = {},
    withData: string[] = ['d-a'],
  ) => {
    calls.reasons = [];
    starts = {};
    const nodes = [
      node('s', null, 'site', 'Site', null),
      node('a', 's', 'meter', 'Feeder A', 'd-a'),
      node('c', 's', 'meter', 'Feeder C', 'd-c'),
    ];
    const settings = {
      get: async () => ({
        schemaVersion: 1,
        currency: 'PKR',
        peakWindows: [],
        peakRatePerKwh: null,
        offPeakRatePerKwh: 10,
        mdiRatePerKw: null,
        fixedChargePerMonth: null,
      }),
    };
    const hierarchy = {
      resolveSite: async () => 's1',
      get: async () => ({ nodes, retired: [] }),
    };
    const energy = {
      nodeEnergy: async (q: { deviceIds: string[] }) => {
        const o = over[q.deviceIds[0]!];
        // what the real service says for a meter left out by its setup (device-only call)
        if (o?.throws) throw new NotFoundException(o.throws);
        if (o?.warns) return { warnings: [o.warns], devices: [] };
        return {
          warnings: [],
          devices: [
            {
              deviceId: q.deviceIds[0],
              // `hours`: whole hours (from T0) that have energy, for the longer windows
              series: o?.hours
                ? o.hours.map((h) => ({
                    ...bucket('1000'),
                    ts: new Date(T0 + h * 3_600_000).toISOString(),
                  }))
                : [
                    {
                      ...bucket(withData.includes(q.deviceIds[0]!) ? '1000' : null),
                      ...(over[q.deviceIds[0]!]?.minutes !== undefined
                        ? { minutes: over[q.deviceIds[0]!]!.minutes }
                        : {}),
                    },
                  ],
            },
          ],
        };
      },
      // one look-up for the whole period, however many 62-day chunks it took
      stoppedNotes: async () => [],
      startsFor: async () => new Map<string, number>(Object.entries(starts)),
      reasonsFor: async (ids: string[], opts: { setup?: Map<string, string> } = {}) => {
        calls.reasons.push([...ids]);
        // as `missingReasons`: a setup reason wins; otherwise only what the test says
        return new Map(
          ids.flatMap((id) => {
            const r = opts.setup?.get(id) ?? over[id]?.reason;
            return r ? [[id, r] as const] : [];
          }),
        );
      },
    };
    // SQL Server engine: the single stored tariff is the one version, as before versions existed
    const versions = new TariffVersionsService(
      new UnsupportedTariffVersionRepository(),
      settings as never,
      {} as never,
    );
    return new CostService(
      settings as never,
      hierarchy as never,
      energy as never,
      {} as never,
      versions,
      {} as never,
      {
        calendarOf: async () => ({
          siteId: 's1',
          timeZone: 'Asia/Karachi',
          rules: [DEFAULT_CALENDAR_RULE],
        }),
      } as never,
    );
  };
  const q = {
    nodeIds: ['a', 'c'],
    from: new Date(T0),
    to: new Date(T0 + 3_600_000),
    grain: 'day' as const,
  };

  it('names the meter without energy next to the total; the cost of the others is unchanged', async () => {
    const r = await make().cost(q as never);
    expect(r.warnings).toContain('The total is partial: data from 1 of 2 meters (Feeder C).');
    expect(r.warnings.join(' ')).toContain('incomplete');
  });
  it('cuts day buckets on the production day only when the window starts on one (C5)', async () => {
    const at06 = Date.parse('2026-12-01T06:00:00+05:00');
    const day = await make().cost({
      ...q,
      from: new Date(at06),
      to: new Date(at06 + 86_400_000),
    } as never);
    expect(day.buckets.map((b) => b.ts)).toEqual(['2026-12-01T06:00:00+05:00']);
    // a bill-date window (midnight) keeps midnight days
    const bill = await make().cost({ ...q, to: new Date(T0 + 86_400_000) } as never);
    expect(bill.buckets.map((b) => b.ts)).toEqual(['2026-12-01T00:00:00+05:00']);
  });

  it('F-10: the note gives the short reason (owner answers 11, 28)', async () => {
    const r = await make({ 'd-c': { reason: 'communication_lost' } }).cost(q as never);
    expect(r.warnings).toContain(
      'The total is partial: data from 1 of 2 meters (Feeder C: comm lost).',
    );
    const setup = await make({ 'd-c': { reason: 'setup_no_tag' } }).cost(q as never);
    expect(setup.warnings).toContain(
      'The total is partial: data from 1 of 2 meters (Feeder C: setup incomplete: no energy tag).',
    );
  });
  it('F-10: a meter left out by its setup is labelled from the failure, never "comm lost" (answer 22)', async () => {
    const tag = await make({ 'd-c': { throws: 'tag "e_act_del" not found on device "d-c"' } }).cost(
      q as never,
    );
    expect(tag.warnings).toContain(
      'The total is partial: data from 1 of 2 meters (Feeder C: setup incomplete: no energy tag).',
    );
    const ctr = await make({
      'd-c': { throws: 'energy is only available for counter tags; not a counter: d-c/e_act_del' },
    }).cost(q as never);
    expect(ctr.warnings.join(' ')).toContain(
      'Feeder C: setup incomplete: energy tag is not a counter',
    );
    const unit = await make({
      'd-c': { warns: 'tag "e_act_del" of device "d-c" has unsupported unit "kJ"' },
    }).cost(q as never);
    expect(unit.warnings.join(' ')).toContain('Feeder C: setup incomplete: unit not supported');
  });
  it('F-10: a meter whose data starts half way through the hour is measured from its start, so it is not flagged (data health start)', async () => {
    const svc = make({ 'd-c': { minutes: 30 } }, ['d-a', 'd-c']);
    starts = { 'd-c': T0 + 1_800_000 };
    const r = await svc.cost(q as never);
    expect(r.warnings.join(' ')).not.toContain('The total is partial');
  });
  const H = 3_600_000;
  const long = (fromH = 0) => ({ ...q, from: new Date(T0 + fromH * H), to: new Date(T0 + 4 * H) });
  const partial = (r: { warnings: string[] }) =>
    r.warnings.find((w) => w.startsWith('The total is partial'));
  it('F-10: a meter retired inside the window is judged up to its retirement date (answer D4)', async () => {
    // four-hour window, retired two hours in: full data for those two hours is complete, a gap before is real
    const run = async (hours: number[]) => {
      const svc = make({ 'd-a': { hours: [0, 1, 2, 3] }, 'd-c': { hours } }, ['d-a', 'd-c']);
      const h = (svc as unknown as { hierarchy: { get: () => Promise<unknown> } }).hierarchy;
      h.get = async () => ({
        nodes: [
          node('s', null, 'site', 'Site', null),
          node('a', 's', 'meter', 'Feeder A', 'd-a'),
          node('c', 's', 'meter', 'Feeder C', 'd-c'),
        ],
        retired: [{ id: 'd-c', retiredAt: new Date(T0 + 2 * H).toISOString() }],
      });
      return partial(await svc.cost(long() as never));
    };
    expect(await run([0, 1])).toBeUndefined();
    expect(await run([0])).toContain('Feeder C: 50% of period');
  });
  it('F-11: the hour that holds the loss of the incomer is judged up to it for the meters still in service', async () => {
    // area X loses its main meter half way through the second hour; area Y keeps its own
    const run = async (minutes: number) => {
      const svc = make({}, ['d-fx', 'd-ty']);
      const meter = (id: string, parentId: string, deviceId: string, isTotal = false) => ({
        ...node(id, parentId, 'meter', id, deviceId),
        isTotal,
      });
      const inner = svc as unknown as {
        hierarchy: { get: () => Promise<unknown> };
        energy: { nodeEnergy: (q: { deviceIds: string[] }) => Promise<unknown> };
      };
      inner.hierarchy.get = async () => ({
        nodes: [
          node('s', null, 'site', 'Site', null),
          node('x', 's', 'area', 'X', null),
          meter('tx', 'x', 'd-tx', true),
          meter('fx', 'x', 'd-fx'),
          node('y', 's', 'area', 'Y', null),
          meter('ty', 'y', 'd-ty', true),
        ],
        retired: [
          {
            id: 'd-tx',
            name: 'tx',
            enabled: false,
            nodeId: 'tx',
            retiredAt: new Date(T0 + 1.5 * H).toISOString(),
          },
        ],
      });
      inner.energy.nodeEnergy = async (query) => ({
        warnings: [],
        devices: [
          {
            deviceId: query.deviceIds[0],
            series: [0, 1].map((h) => ({
              ...bucket('1000'),
              ts: new Date(T0 + h * H).toISOString(),
              ...(h === 1 ? { minutes, complete: false } : {}),
            })),
          },
        ],
      });
      const r = await svc.cost({ ...long(), nodeIds: ['x', 'y'] } as never);
      return r.warnings;
    };
    const short = 'Energy data is incomplete for part of the period';
    expect(await run(30)).not.toContain(short);
    // a real gap before the date is still said
    expect(await run(20)).toContain(short);
  });
  it('F-10: a meter is measured from its start; buckets from before it do not hide a gap after it (answer D3)', async () => {
    // data in hours 0-1 (before it was re-enabled), re-enabled at hour 2, data in hour 3 only: the share is 1 of 2
    const svc = make({ 'd-a': { hours: [0, 1, 2, 3] }, 'd-c': { hours: [0, 1, 3] } }, [
      'd-a',
      'd-c',
    ]);
    starts = { 'd-c': T0 + 2 * H };
    expect(partial(await svc.cost(long() as never))).toContain('Feeder C: 50% of period');
    const ok = make({ 'd-a': { hours: [0, 1, 2, 3] }, 'd-c': { hours: [0, 1, 2, 3] } }, [
      'd-a',
      'd-c',
    ]);
    starts = { 'd-c': T0 + 2 * H };
    expect(partial(await ok.cost(long() as never))).toBeUndefined();
  });
  it('F-10: only whole hours are judged, as the cost counts them (a start half way into an hour)', async () => {
    // from 00:30: the cost counts hours 1-3, so three full hours are complete; judging from 00:30 would say 86%
    const svc = make({ 'd-a': { hours: [1, 2, 3] }, 'd-c': { hours: [1, 2, 3] } }, ['d-a', 'd-c']);
    const r = await svc.cost({ ...long(), from: new Date(T0 + H / 2) } as never);
    expect(partial(r)).toBeUndefined();
  });
  it('F-10: a feeder with data for under 90% of the period flags the cost as partial (owner answer 200)', async () => {
    const r = await make({ 'd-c': { minutes: 30 } }, ['d-a', 'd-c']).cost(q as never);
    expect(r.warnings).toContain(
      'The total is partial: data from 1 of 2 meters (Feeder C: 50% of period).',
    );
    const near = await make({ 'd-c': { minutes: 56 } }, ['d-a', 'd-c']).cost(q as never);
    expect(near.warnings).toContain(
      'The total is partial: incomplete data (Feeder C: 93% of period).',
    );
    expect(near.incomplete).toBe(true);
    const full = await make({}, ['d-a', 'd-c']).cost(q as never);
    expect(full.warnings.join(' ')).not.toContain('The total is partial');
    expect(full.incomplete).toBeUndefined();
  });
  it('F-10: at 95% to 99% the cost says it is partial, but does not hide a loss (answers 18, 19, 200)', async () => {
    const r = await make({ 'd-c': { minutes: 58 } }, ['d-a', 'd-c']).cost(q as never);
    expect(r.warnings).toContain(
      'The total is partial: incomplete data (Feeder C: 96% of period).',
    );
    expect(r.incomplete).toBeUndefined();
  });
  it("F-10: over several 62-day chunks a meter gets one share and one reason, not the last chunk's", async () => {
    // 75 days = two chunks; d-c has energy only in the first, d-a in both
    const from = T0 - 75 * 86_400_000;
    const long = { ...q, from: new Date(from), to: new Date(T0 + 3_600_000) };
    const svc = make({ 'd-c': { reason: 'no_data' } }, ['d-a', 'd-c']);
    const energy = (svc as unknown as { energy: { nodeEnergy: (x: never) => Promise<unknown> } })
      .energy;
    const base = energy.nodeEnergy.bind(energy);
    energy.nodeEnergy = async (x: { deviceIds: string[]; from: Date }) => {
      const r = (await base(x as never)) as { devices: { series: { energy: string | null }[] }[] };
      // d-c is empty in the second chunk
      if (x.deviceIds[0] === 'd-c' && x.from.getTime() > from)
        r.devices[0]!.series[0]!.energy = null;
      return r;
    };
    const r = await svc.cost(long as never);
    const note = r.warnings.find((w) => w.startsWith('The total is partial'))!;
    expect(note).toContain('Feeder C');
    expect(note).toContain('% of period');
    expect(note).not.toContain('no data in period');
    // asked once for the whole period, not once per meter per chunk
    expect(calls.reasons).toHaveLength(1);
  });
  it('F-10: the last 62-day chunk counts too', async () => {
    // d-c has energy only in the second chunk: it must not read as "no data in period"
    const from = T0 - 75 * 86_400_000;
    const long = { ...q, from: new Date(from), to: new Date(T0 + 3_600_000) };
    const svc = make({}, ['d-a', 'd-c']);
    const energy = (svc as unknown as { energy: { nodeEnergy: (x: never) => Promise<unknown> } })
      .energy;
    const base = energy.nodeEnergy.bind(energy);
    energy.nodeEnergy = async (x: { deviceIds: string[]; from: Date }) => {
      const r = (await base(x as never)) as { devices: { series: { energy: string | null }[] }[] };
      if (x.deviceIds[0] === 'd-c' && x.from.getTime() === from)
        r.devices[0]!.series[0]!.energy = null;
      return r;
    };
    const r = await svc.cost(long as never);
    const note = r.warnings.find((w) => w.startsWith('The total is partial'))!;
    expect(note).toContain('% of period');
    expect(note).not.toContain('data from 1 of 2 meters (Feeder C)');
    expect(note).not.toContain('no data');
  });
  it('F-10: over 75 days the share is worked out from all the chunks', async () => {
    // d-c has every hour of the first 900 of 1800: exactly half
    const from = T0 - 75 * 86_400_000;
    const long = { ...q, from: new Date(from), to: new Date(T0) };
    const svc = make({}, ['d-a', 'd-c']);
    const energy = (svc as unknown as { energy: { nodeEnergy: unknown } }).energy;
    energy.nodeEnergy = async (x: { deviceIds: string[]; from: Date; to: Date }) => {
      const id = x.deviceIds[0]!;
      const series = [];
      for (let t = x.from.getTime(); t < x.to.getTime(); t += 3_600_000)
        if (id === 'd-a' || t < from + 900 * 3_600_000)
          series.push({ ...bucket('1000'), ts: new Date(t).toISOString() });
      return { warnings: [], devices: [{ deviceId: id, series }] };
    };
    const r = await svc.cost(long as never);
    expect(r.warnings).toContain(
      'The total is partial: data from 1 of 2 meters (Feeder C: 50% of period).',
    );
  });
  it('F-10: an unsupported unit is named as a setup problem', async () => {
    const warns = 'tag "e_act_del" of device "d-c" has unsupported unit "kJ"';
    const r = await make({ 'd-c': { warns } }, ['d-a']).cost(q as never);
    expect(r.warnings).toContain(
      'The total is partial: data from 1 of 2 meters (Feeder C: setup incomplete: unit not supported).',
    );
  });
  it('a site whose day starts at 06:30 keeps midnight buckets: hourly data cannot be cut there', async () => {
    const svc = make();
    (svc as unknown as { calendar: unknown }).calendar = {
      calendarOf: async () => ({
        siteId: 's1',
        timeZone: 'Asia/Karachi',
        rules: [
          {
            effectiveFrom: null,
            dayStart: '06:30',
            shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
          },
        ],
      }),
    };
    const from = Date.parse('2026-12-01T06:30:00+05:00');
    const r = await svc.cost({
      ...q,
      from: new Date(from),
      to: new Date(from + 86_400_000),
    } as never);
    expect(r.buckets[0]!.ts).toBe('2026-12-01T00:00:00+05:00');
  });

  it('has no such note when every meter has data', async () => {
    const r = await make().cost({ ...q, nodeIds: ['a'] } as never);
    expect(r.warnings.join(' ')).not.toContain('data from');
  });
});
