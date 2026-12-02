import { DataHealthService, minutesInRange } from './data-health.service';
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
    const repo = { analogTagCounts, dataHealth } as unknown as HistoryRepository;
    const svc = new DataHealthService(repo);
    let now = 1_000;
    svc.now = () => now;
    return { svc, analogTagCounts, dataHealth, tick: (ms: number) => (now += ms) };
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
});
