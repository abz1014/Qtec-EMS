import { NotFoundException } from '@nestjs/common';
import { HistoryRepository, LatestRecord } from '../history/history.repository';
import { productionDayAt, type CalendarRule } from '@qtech-ems/contracts';
import { ProductionCalendarService } from '../production-calendar/production-calendar.service';
import { OverviewService } from './overview.service';

const rec = (over: Partial<LatestRecord>): LatestRecord => ({
  device_id: 'mtr-10',
  key: 'p_total',
  unit: 'W',
  is_counter: false,
  value: 1,
  quality: 0,
  time: new Date('2026-12-02T10:00:00Z'),
  ...over,
});

/** One hourly energy row per hour of the production day that has started (06:00 day: 01:00Z start). */
const hourRows = (tag: number, from: string, hours: number, wh: number, complete = true) =>
  Array.from({ length: hours }, (_, i) => ({
    tag_id: tag,
    ts: new Date(Date.parse(from) + i * 3_600_000),
    energy: String(i === 0 ? wh : 0),
    complete,
  }));

function make(opts: { thresholdS?: number; rules?: CalendarRule[] } = {}) {
  const repo = {
    listDevices: jest.fn().mockResolvedValue([
      { id: 'mtr-10', name: 'Meter 10' },
      { id: 'mtr-11', name: 'Meter 11' },
      { id: 'mtr-12', name: 'Meter 12' },
    ]),
    getDevice: jest.fn(async (id: string) => (id === 'mtr-10' ? { id } : null)),
    latest: jest
      .fn()
      .mockResolvedValue([
        rec({}),
        rec({ key: 'e_act_del', unit: 'Wh', is_counter: true, value: 5000 }),
        rec({ device_id: 'mtr-11', time: new Date('2026-12-02T09:59:00Z') }),
        rec({ device_id: 'mtr-12', quality: 2, value: null }),
      ]),
    lastGoodReadings: jest.fn().mockResolvedValue([]),
    findTags: jest.fn().mockResolvedValue([
      { id: 1, device_id: 'mtr-10', key: 'e_act_del', unit: 'Wh', is_counter: true },
      { id: 2, device_id: 'mtr-11', key: 'e_act_del', unit: 'Wh', is_counter: true },
    ]),
    // 10:00:10Z is 15:00 site time: ten hours since the 06:00 day start (01:00Z), the tenth still running
    energy: jest.fn().mockResolvedValue(hourRows(1, '2026-12-02T01:00:00Z', 10, 12345)),
  };
  const calendar = {
    todayByDevice: jest.fn(async (at: number) => {
      const day = productionDayAt(opts.rules ?? [], 'Asia/Karachi', at);
      return new Map(['mtr-10', 'mtr-11', 'mtr-12'].map((id) => [id, day] as const));
    }),
  };
  const svc = new OverviewService(
    repo as unknown as HistoryRepository,
    {
      onlineThresholdS: opts.thresholdS,
    } as never,
    calendar as unknown as ProductionCalendarService,
  );
  return { svc, repo };
}

describe('OverviewService', () => {
  it('latest returns a value per tag and 404s unknown devices', async () => {
    const { svc, repo } = make();
    const r = await svc.latest('mtr-10');
    expect(repo.latest).toHaveBeenCalledWith('mtr-10', 3);
    expect(r.device_id).toBe('mtr-10');
    expect(r.values[0]).toEqual({
      key: 'p_total',
      unit: 'W',
      value: 1,
      quality: 0,
      time: '2026-12-02T10:00:00.000Z',
    });
    await expect(svc.latest('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('computes online from the latest good sample and today_kwh from ems_energy', async () => {
    const { svc, repo } = make();
    const o = await svc.overview(new Date('2026-12-02T10:00:10Z'));
    expect(o.generated_at).toBe('2026-12-02T10:00:10.000Z');
    const [a, b, c] = o.devices;
    expect(a).toMatchObject({
      id: 'mtr-10',
      online: true,
      last_seen: '2026-12-02T10:00:00.000Z',
      today_kwh: 12.345,
      today_complete: true,
    });
    expect(a.values.e_act_del).toEqual({
      value: 5000,
      quality: 0,
      time: '2026-12-02T10:00:00.000Z',
      unit: 'Wh',
    });
    expect(b).toMatchObject({
      id: 'mtr-11',
      online: false,
      today_kwh: null,
      today_complete: false,
    });
    expect(c).toMatchObject({ id: 'mtr-12', online: false, last_seen: null });
    const [ids, from, to, grain] = repo.energy.mock.calls[0];
    expect(ids).toEqual([1, 2]);
    expect(grain).toBe('hour');
    // the production day: 06:00 to 06:00 site time, not the calendar day
    expect(from.toISOString()).toBe('2026-12-02T01:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-03T01:00:00.000Z');
  });

  it('F-17b: last_seen is the newer of the current good value and the stored time', async () => {
    const { svc, repo } = make();
    repo.lastGoodReadings.mockResolvedValue([
      { device_id: 'mtr-10', last_bucket: new Date('2026-12-02T09:00:00Z') },
      { device_id: 'mtr-11', last_bucket: new Date('2026-12-02T09:59:30Z') },
      // 5 s old, inside the online threshold: a stored time must not make the meter online
      { device_id: 'mtr-12', last_bucket: new Date('2026-12-02T10:00:05Z') },
    ]);
    repo.findTags.mockResolvedValue([
      { id: 3, device_id: 'mtr-12', key: 'e_act_del', unit: 'Wh', is_counter: true },
    ]);
    repo.energy.mockResolvedValue(hourRows(3, '2026-12-02T01:00:00Z', 10, 500));
    const [a, b, c] = (await svc.overview(new Date('2026-12-02T10:00:10Z'))).devices;
    expect(repo.lastGoodReadings).toHaveBeenCalledWith(['mtr-10', 'mtr-11', 'mtr-12']);
    expect(a!.last_seen).toBe('2026-12-02T10:00:00.000Z');
    expect(b!.last_seen).toBe('2026-12-02T09:59:30.000Z');
    // newest row failed: last seen is known, but it is not online and today's energy stays hidden
    expect(c).toMatchObject({
      online: false,
      last_seen: '2026-12-02T10:00:05.000Z',
      today_kwh: null,
      today_complete: false,
    });
  });

  it.each([
    ['Wh', '12345'],
    ['kWh', '12.345'],
    ['MWh', '0.012345'],
  ])('C-8: today_kwh is the same for a %s counter (%s stored)', async (unit, stored) => {
    const { svc, repo } = make();
    repo.findTags.mockResolvedValue([
      { id: 1, device_id: 'mtr-10', key: 'e_act_del', unit, is_counter: true },
    ]);
    repo.energy.mockResolvedValue([
      ...hourRows(1, '2026-12-02T01:00:00Z', 9, 0),
      { tag_id: 1, ts: new Date('2026-12-02T10:00:00Z'), energy: stored, complete: true },
    ]);
    const o = await svc.overview(new Date('2026-12-02T10:00:10Z'));
    expect(o.devices[0]!.today_kwh).toBeCloseTo(12.345, 9);
  });

  it.each([
    ['05:59:30 PKT', '2026-12-02T00:59:30Z', '2026-12-01T01:00:00.000Z'],
    ['06:00:00 PKT', '2026-12-02T01:00:00Z', '2026-12-02T01:00:00.000Z'],
    ['00:00:30 PKT', '2026-12-02T19:00:30Z', '2026-12-02T01:00:00.000Z'],
    ['23:59:30 PKT', '2026-12-03T18:59:30Z', '2026-12-03T01:00:00.000Z'],
  ])(
    'asks for the production day (06:00 to 06:00) of the given now at %s',
    async (_label, now, dayStart) => {
      const { svc, repo } = make();
      await svc.overview(new Date(now));
      const [, from, to] = repo.energy.mock.calls[0];
      expect(from.toISOString()).toBe(dayStart);
      expect(to.getTime() - from.getTime()).toBe(86_400_000);
    },
  );

  it('follows the site calendar: a 07:00 day start moves the window', async () => {
    const { svc, repo } = make({
      rules: [
        {
          effectiveFrom: null,
          dayStart: '07:00',
          shifts: [
            { name: 'Day', start: '07:00', lengthMinutes: 720 },
            { name: 'Night', start: '19:00', lengthMinutes: 720 },
          ],
        },
      ],
    });
    await svc.overview(new Date('2026-12-02T10:00:10Z'));
    const [, from] = repo.energy.mock.calls[0];
    expect(from.toISOString()).toBe('2026-12-02T02:00:00.000Z');
  });

  it('shows no energy for a day that does not start on a whole hour (needs 15-minute data, later PR)', async () => {
    const { svc, repo } = make({
      rules: [
        {
          effectiveFrom: null,
          dayStart: '06:30',
          shifts: [{ name: 'All', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
    });
    const o = await svc.overview(new Date('2026-12-02T10:00:10Z'));
    expect(repo.energy).not.toHaveBeenCalled();
    expect(o.devices[0]!.today_kwh).toBeNull();
  });

  it('marks today incomplete when an hour of the day has no row yet', async () => {
    const { svc, repo } = make();
    repo.energy.mockResolvedValue(hourRows(1, '2026-12-02T01:00:00Z', 8, 12345));
    const o = await svc.overview(new Date('2026-12-02T10:00:10Z'));
    expect(o.devices[0]!.today_kwh).toBeCloseTo(12.345, 9);
    expect(o.devices[0]!.today_complete).toBe(false);
  });

  it('does not flag today incomplete during the first minute of a new hour', async () => {
    const { svc, repo } = make();
    // 10:00:30Z: the tenth hour (09:00-10:00Z) is finished, the eleventh has run 30 s and has no row yet
    repo.energy.mockResolvedValue(hourRows(1, '2026-12-02T01:00:00Z', 9, 12345));
    const early = await svc.overview(new Date('2026-12-02T10:00:30Z'));
    expect(early.devices[0]!.today_complete).toBe(true);
    // 10:01:10Z: that hour has a whole minute, so its row is now expected
    const later = await svc.overview(new Date('2026-12-02T10:01:10Z'));
    expect(later.devices[0]!.today_complete).toBe(false);
  });

  it('honours a configured threshold', async () => {
    const { svc } = make({ thresholdS: 120 });
    const o = await svc.overview(new Date('2026-12-02T10:01:00Z'));
    expect(o.devices[0].online).toBe(true);
    expect(o.devices[1].online).toBe(true);
  });
});
