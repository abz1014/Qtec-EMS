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

  it('an online meter that never recorded the energy tag is "no energy reading" (answer 44)', async () => {
    const now = new Date('2026-12-16T10:00:00Z');
    const t = new Date(now.getTime() - 1000);
    const hist = {
      latest: async (d: string | null) => [
        { device_id: d, key: 'p_total', quality: 0, time: t },
        ...(d === 'd-b' ? [{ device_id: d, key: 'e_act_del', quality: 0, time: t }] : []),
      ],
    } as unknown as HistoryRepository;
    const r = await missingReasons(hist, ['d-a', 'd-b'], now, 15_000, { tagKey: 'e_act_del' });
    expect(r.get('d-a')).toBe('no_energy_reading');
    expect(r.get('d-b')).toBe('no_data');
  });

  it('a setup problem is never worded as communication lost, and is not looked up (answer 22)', async () => {
    const asked: Array<string | null> = [];
    const hist = {
      latest: async (d: string | null) => {
        asked.push(d);
        return [];
      },
    } as unknown as HistoryRepository;
    const r = await missingReasons(hist, ['d-a', 'd-b'], new Date(), 15_000, {
      setup: new Map([['d-a', 'setup_no_tag' as const]]),
    });
    expect(r.get('d-a')).toBe('setup_no_tag');
    expect(r.get('d-b')).toBe('communication_lost');
    expect(asked).toEqual(['d-b']);
  });
});
