import { measuredFrom, missingReasons } from './coverage-reasons';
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

describe('measuredFrom (F-10, same start as data health #286)', () => {
  const at = (iso: string) => new Date(iso);
  const hist = (calls: { n: number }) =>
    ({
      analogTagCounts: async () => {
        calls.n += 1;
        return [
          { device_id: 'd-a', enabled_at: at('2026-12-10T00:00:00Z') },
          { device_id: 'd-b', enabled_at: null },
          { device_id: 'd-d', enabled_at: at('2026-12-14T00:00:00Z') },
        ];
      },
      firstAnalogSamples: async () => [
        { device_id: 'd-a', first_bucket: at('2026-12-12T00:00:00Z') },
        { device_id: 'd-b', first_bucket: at('2026-12-11T00:00:00Z') },
        { device_id: 'd-d', first_bucket: at('2026-12-12T00:00:00Z') },
      ],
    }) as unknown as HistoryRepository;

  it('is the later of enabled_at and the first reading; a meter with neither is absent', async () => {
    const calls = { n: 0 };
    const m = await measuredFrom(hist(calls), ['d-a', 'd-b', 'd-c'], at('2026-12-16T00:00:00Z'));
    expect(m.get('d-a')).toBe(at('2026-12-12T00:00:00Z').getTime());
    expect(m.get('d-b')).toBe(at('2026-12-11T00:00:00Z').getTime());
    expect(m.has('d-c')).toBe(false);
  });
  it('a failed look-up gives no start (the whole period counts), it never throws', async () => {
    const bad = {
      analogTagCounts: async () => {
        throw new Error('db down');
      },
    } as unknown as HistoryRepository;
    expect((await measuredFrom(bad, ['d-a'], new Date())).size).toBe(0);
    expect((await measuredFrom(bad, [], new Date())).size).toBe(0);
  });

  it('the enabled_at list is kept for 30 seconds: not asked again inside it, asked again after it', async () => {
    const calls = { n: 0 };
    const h = hist(calls);
    const now = Date.parse('2026-12-16T10:00:00Z');
    await measuredFrom(h, ['d-a'], at('2026-12-16T00:00:00Z'), now);
    await measuredFrom(h, ['d-b'], at('2026-12-16T00:00:00Z'), now + 29_000);
    expect(calls.n).toBe(1); // never refreshed would be wrong the other way: see below
    await measuredFrom(h, ['d-a'], at('2026-12-16T00:00:00Z'), now + 31_000);
    expect(calls.n).toBe(2);
  });
  it('a different repository has its own list', async () => {
    const c1 = { n: 0 };
    const c2 = { n: 0 };
    const now = Date.now();
    await measuredFrom(hist(c1), ['d-a'], new Date(), now);
    await measuredFrom(hist(c2), ['d-a'], new Date(), now);
    expect([c1.n, c2.n]).toEqual([1, 1]);
  });
});

describe('measuredFrom: enabled again after the first reading', () => {
  it('takes enabled_at when it is the later one', async () => {
    const hist = {
      analogTagCounts: async () => [
        { device_id: 'd', enabled_at: new Date('2026-12-14T00:00:00Z') },
      ],
      firstAnalogSamples: async () => [
        { device_id: 'd', first_bucket: new Date('2026-12-12T00:00:00Z') },
      ],
    } as unknown as HistoryRepository;
    const m = await measuredFrom(hist, ['d'], new Date('2026-12-16T00:00:00Z'));
    expect(m.get('d')).toBe(Date.parse('2026-12-14T00:00:00Z'));
  });
});
