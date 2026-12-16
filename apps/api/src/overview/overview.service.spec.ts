import { NotFoundException } from '@nestjs/common';
import { HistoryRepository, LatestRecord } from '../history/history.repository';
import { OverviewService, karachiDayStart } from './overview.service';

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

function make(opts: { thresholdS?: number } = {}) {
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
    findTags: jest.fn().mockResolvedValue([
      { id: 1, device_id: 'mtr-10', key: 'e_act_del', unit: 'Wh', is_counter: true },
      { id: 2, device_id: 'mtr-11', key: 'e_act_del', unit: 'Wh', is_counter: true },
    ]),
    energy: jest.fn().mockResolvedValue([{ tag_id: 1, energy: '12345', complete: true }]),
  };
  const svc = new OverviewService(
    repo as unknown as HistoryRepository,
    {
      onlineThresholdS: opts.thresholdS,
    } as never,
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
    expect(grain).toBe('day');
    expect(from.toISOString()).toBe('2026-12-01T19:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-02T19:00:00.000Z');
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
    repo.energy.mockResolvedValue([{ tag_id: 1, energy: stored, complete: true }]);
    const o = await svc.overview(new Date('2026-12-02T10:00:10Z'));
    expect(o.devices[0]!.today_kwh).toBeCloseTo(12.345, 9);
  });

  it.each([
    ['00:00:30 PKT', '2026-12-02T19:00:30Z', '2026-12-02T19:00:00.000Z'],
    ['23:59:30 PKT', '2026-12-03T18:59:30Z', '2026-12-02T19:00:00.000Z'],
    ['00:00:00 PKT', '2026-12-02T19:00:00Z', '2026-12-02T19:00:00.000Z'],
  ])('asks for the Karachi day of the given now at %s', async (_label, now, dayStart) => {
    const { svc, repo } = make();
    await svc.overview(new Date(now));
    const [, from, to] = repo.energy.mock.calls[0];
    expect(from.toISOString()).toBe(dayStart);
    expect(to.getTime() - from.getTime()).toBe(86_400_000);
  });

  it('honours a configured threshold', async () => {
    const { svc } = make({ thresholdS: 120 });
    const o = await svc.overview(new Date('2026-12-02T10:01:00Z'));
    expect(o.devices[0].online).toBe(true);
    expect(o.devices[1].online).toBe(true);
  });

  it('karachiDayStart', () => {
    expect(karachiDayStart(new Date('2026-12-01T18:59:59Z')).toISOString()).toBe(
      '2026-11-30T19:00:00.000Z',
    );
    expect(karachiDayStart(new Date('2026-12-01T19:00:00Z')).toISOString()).toBe(
      '2026-12-01T19:00:00.000Z',
    );
  });
});
