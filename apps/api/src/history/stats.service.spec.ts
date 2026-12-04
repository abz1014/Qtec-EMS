import { BadRequestException, NotFoundException, NotImplementedException } from '@nestjs/common';
import { HistoryRepository } from './history.repository';
import { StatsRecord, StatsRepository, UnsupportedStatsRepository } from './stats.repository';
import { StatsService, parseStatsQuery } from './stats.service';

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
  return { svc: new StatsService(history, repo), repo };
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
