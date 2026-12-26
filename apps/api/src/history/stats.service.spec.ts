import { BadRequestException, NotFoundException, NotImplementedException } from '@nestjs/common';
import { HistoryRepository } from './history.repository';
import { StatsRecord, StatsRepository, UnsupportedStatsRepository } from './stats.repository';
import { StatsService, bucketMaxBatchSize, parseStatsQuery } from './stats.service';
import {
  MeterReplacementRepository,
  UnsupportedMeterReplacementRepository,
} from '../app-db/meter-replacement.repositories';

const at = (s: string) => new Date(s);

function build(rows: StatsRecord[], refined: Date | null = null) {
  const history = {
    getDevice: jest.fn(async (id: string) => (id === 'd1' ? { id } : null)),
    findTags: jest.fn(async () => [
      { id: 1, device_id: 'd1', key: 'p_total', unit: 'W', is_counter: false },
      { id: 2, device_id: 'd1', key: 'e_act', unit: 'Wh', is_counter: true },
    ]),
  } as unknown as HistoryRepository;
  const repo = {
    stats: jest.fn(async () => rows),
    refineMinute: jest.fn(async () => refined),
  } as unknown as StatsRepository;
  return {
    svc: new StatsService(history, repo, new UnsupportedMeterReplacementRepository()),
    repo,
  };
}

const row: StatsRecord = {
  tag_id: 1,
  min: 5,
  max: 412,
  avg: 200,
  min_at: at('2025-03-10T03:04:00Z'),
  max_at: at('2025-03-10T09:32:00Z'),
};

describe('StatsService', () => {
  it('returns min/max with timestamps to the minute for a short range (sample_1m)', async () => {
    const { svc, repo } = build([row]);
    const r = await svc.stats(
      'd1',
      ['p_total'],
      at('2025-03-10T00:00:00Z'),
      at('2025-03-11T00:00:00Z'),
    );
    expect(r.resolution).toBe('1m');
    expect(r.stats[0]).toEqual({
      key: 'p_total',
      unit: 'W',
      min: 5,
      minAt: '2025-03-10T03:04:00.000Z',
      max: 412,
      maxAt: '2025-03-10T09:32:00.000Z',
      avg: 200,
      resolution: '1m',
    });
    expect(repo.refineMinute).not.toHaveBeenCalled();
  });

  it('uses sample_1h beyond 2 days and refines the hour to the minute', async () => {
    const { svc, repo } = build(
      [{ ...row, min_at: at('2025-03-10T03:00:00Z'), max_at: at('2025-03-10T09:00:00Z') }],
      at('2025-03-10T09:32:00Z'),
    );
    const r = await svc.stats(
      'd1',
      ['p_total'],
      at('2025-03-01T00:00:00Z'),
      at('2025-03-20T00:00:00Z'),
    );
    expect(r.resolution).toBe('1h');
    expect(repo.stats).toHaveBeenCalledWith([1], expect.any(Date), expect.any(Date), '1h');
    expect(r.stats[0]!.maxAt).toBe('2025-03-10T09:32:00.000Z');
  });

  it('falls back to the hour when 1-minute data is gone', async () => {
    const { svc } = build([{ ...row, max_at: at('2025-03-10T09:00:00Z') }], null);
    const r = await svc.stats(
      'd1',
      ['p_total'],
      at('2025-01-01T00:00:00Z'),
      at('2025-03-20T00:00:00Z'),
    );
    expect(r.stats[0]!.maxAt).toBe('2025-03-10T09:00:00.000Z');
  });

  it('flags unknown and counter keys and reports empty ranges as nulls', async () => {
    const { svc } = build([]);
    const r = await svc.stats(
      'd1',
      ['p_total', 'e_act', 'zzz'],
      at('2025-03-10T00:00:00Z'),
      at('2025-03-10T01:00:00Z'),
    );
    expect(r.stats.map((s) => [s.key, s.error, s.min])).toEqual([
      ['p_total', undefined, null],
      ['e_act', 'not_analog', null],
      ['zzz', 'not_found', null],
    ]);
  });

  it('404 for an unknown device', async () => {
    const { svc } = build([]);
    await expect(
      svc.stats('x', ['a'], at('2025-03-10T00:00:00Z'), at('2025-03-10T01:00:00Z')),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('StatsService, the kept links', () => {
  it('reads them again after 2 seconds, also when the clock of the PC was set back', async () => {
    const list = jest.fn(async () => []);
    const svc = new StatsService(
      {
        getDevice: async () => ({ id: 'd', enabled: true }),
        findTags: async () => [],
      } as unknown as HistoryRepository,
      {} as StatsRepository,
      { list } as unknown as MeterReplacementRepository,
    );
    const read = () => svc.stats('d', ['p_total'], new Date(0), new Date(60_000));
    const steady = jest.spyOn(performance, 'now').mockReturnValue(10_000);
    const wall = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 0, 1, 12));
    await read();
    await read();
    expect(list).toHaveBeenCalledTimes(1);
    steady.mockReturnValue(13_000);
    wall.mockReturnValue(Date.UTC(2027, 0, 1, 11));
    await read();
    expect(list).toHaveBeenCalledTimes(2);
    steady.mockRestore();
    wall.mockRestore();
  });
});

describe('parseStatsQuery', () => {
  const base = { from: '2025-03-10T00:00:00Z', to: '2025-03-11T00:00:00Z' };
  it('parses a key list', () => {
    expect(parseStatsQuery({ ...base, keys: 'p_total,v_an' }).keys).toEqual(['p_total', 'v_an']);
  });
  it('rejects missing keys, more than 20 keys, bad ranges', () => {
    expect(() => parseStatsQuery(base)).toThrow(BadRequestException);
    const many = Array.from({ length: 21 }, (_, i) => `k${i}`).join(',');
    expect(() => parseStatsQuery({ ...base, keys: many })).toThrow(BadRequestException);
    expect(() => parseStatsQuery({ keys: 'a', from: base.to, to: base.from })).toThrow(
      BadRequestException,
    );
  });
});

describe('UnsupportedStatsRepository', () => {
  it('answers 501 with a clear message', () => {
    expect(() => new UnsupportedStatsRepository('mssql').stats()).toThrow(NotImplementedException);
    expect(() => new UnsupportedStatsRepository('mssql').stats()).toThrow(/PostgreSQL only/);
  });
});

describe('StatsService.bucketMax batching', () => {
  const H = 3_600_000;
  const T0 = Date.parse('2025-03-10T00:00:00Z');

  function setup(devices: string[]) {
    const tags = devices.flatMap((d, i) =>
      ['p_dmd_present', 'p_dmd_peak', 'p_total'].map((key, k) => ({
        id: i * 3 + k + 1,
        device_id: d,
        key,
        unit: 'kW',
        is_counter: false,
      })),
    );
    const history = {
      findTags: jest.fn(async () => tags),
      listDevices: jest.fn(async () => []),
    } as unknown as HistoryRepository;
    const sizes: number[] = [];
    const repo = {
      // one row per window and tag; the value encodes the window start so a wrong offset shows
      windowMax: jest.fn(async (ids: number[], ws: { from: Date; to: Date }[]) => {
        sizes.push(ws.length);
        return ws.flatMap((w, i) =>
          ids.map((id) => ({ w: i, tag_id: id, max: w.from.getTime() / H + id, max_at: w.from })),
        );
      }),
      refineMinutes: jest.fn(),
    } as unknown as StatsRepository;
    return {
      svc: new StatsService(history, repo, new UnsupportedMeterReplacementRepository()),
      sizes,
      tags,
    };
  }
  const windows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      from: new Date(T0 + i * H),
      to: new Date(T0 + (i + 1) * H),
    }));

  it('sizes a batch by windows and by window x tag cells', () => {
    expect(bucketMaxBatchSize(3)).toBe(60);
    expect(bucketMaxBatchSize(12)).toBe(60);
    expect(bucketMaxBatchSize(150)).toBe(13);
    expect(bucketMaxBatchSize(5000)).toBe(1);
  });

  it('splits 130 windows of one meter into 60, 60 and 10 and keeps every value on its window', async () => {
    const { svc, sizes } = setup(['d1']);
    const ws = windows(130);
    const out = await svc.bucketMax(['d1'], ['p_dmd_present', 'p_dmd_peak', 'p_total'], ws);
    expect(sizes).toEqual([60, 60, 10]);
    ws.forEach((w, i) => {
      expect(out[0]![i]!.map((e) => e.max)).toEqual(
        [1, 2, 3].map((id) => w.from.getTime() / H + id),
      );
      expect(out[0]![i]![0]!.maxAt).toBe(w.from.toISOString());
    });
  });

  it('shrinks the batch for a site with many meters (50 meters x 3 tags: 13 windows per call)', async () => {
    const devices = Array.from({ length: 50 }, (_, i) => `d${i}`);
    const { svc, sizes, tags } = setup(devices);
    const ws = windows(30);
    const out = await svc.bucketMax(devices, ['p_dmd_present', 'p_dmd_peak', 'p_total'], ws);
    expect(sizes).toEqual([13, 13, 4]);
    for (const [di] of devices.entries())
      ws.forEach((w, wi) => {
        const t = tags[di * 3]!;
        expect(out[di]![wi]![0]!.max).toBe(w.from.getTime() / H + t.id);
      });
  });
});
