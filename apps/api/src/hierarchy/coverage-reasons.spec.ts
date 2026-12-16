import { missingReasons } from './coverage-reasons';
import type { HistoryRepository } from '../history/history.repository';

describe('missingReasons', () => {
  it('asks only for the missing meters, never the whole site', async () => {
    const asked: Array<string | null> = [];
    const now = new Date('2026-12-16T10:00:00Z');
    const hist = {
      latest: async (d: string | null) => {
        asked.push(d);
        return d === 'd-a'
          ? [{ device_id: 'd-a', key: 'p', quality: 0, time: new Date(now.getTime() - 1000) }]
          : [];
      },
    } as unknown as HistoryRepository;
    const r = await missingReasons(hist, ['d-a', 'd-b', 'd-a'], now, 15_000);
    expect(asked.sort()).toEqual(['d-a', 'd-b']);
    expect(r.get('d-a')).toBe('no_data');
    expect(r.get('d-b')).toBe('communication_lost');
  });
});
