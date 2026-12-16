import { SystemHealthChecks } from './system-health.checks';
import { HistoryRepository } from '../history/history.repository';

describe('SystemHealthChecks.dataHealth (hour window clipped to the first reading)', () => {
  const now = Date.parse('2025-03-10T01:00:00Z');
  const at = (m: number) => new Date(Date.parse('2025-03-10T00:00:00Z') + m * 60_000);

  const make = (opts: {
    tags?: number;
    good?: number;
    firsts?: Record<string, Date>;
    devices?: string[];
  }) => {
    const devices = opts.devices ?? ['m1'];
    const repo = {
      analogTagCounts: jest
        .fn()
        .mockResolvedValue(devices.map((d) => ({ device_id: d, tags: opts.tags ?? 2 }))),
      dataHealth: jest
        .fn()
        .mockResolvedValue(
          opts.good === undefined
            ? []
            : [{ device_id: 'm1', good_slots: opts.good, last_good: null }],
        ),
      firstAnalogSamples: jest.fn().mockResolvedValue(
        Object.entries(opts.firsts ?? {}).map(([device_id, first_bucket]) => ({
          device_id,
          first_bucket,
        })),
      ),
    } as unknown as HistoryRepository;
    return { checks: new SystemHealthChecks(repo), devices };
  };

  it('fresh start (no readings yet): unknown, so no alarm', async () => {
    const { checks } = make({});
    expect(await checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: null }]);
  });

  it('under 10 minutes of history: unknown even with perfect data', async () => {
    const { checks } = make({ good: 10, firsts: { m1: at(55) } });
    expect(await checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: null }]);
  });

  it('partial first hour: measured over the collected 30 minutes', async () => {
    const { checks } = make({ good: 60, firsts: { m1: at(30) } });
    expect(await checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: 100 }]);
  });

  it('real outage after collecting for days: low percentage (alarm still fires)', async () => {
    const { checks } = make({ good: 24, firsts: { m1: at(-5000) } });
    // 2 tags x 60 min = 120 expected; 24 good -> 20 %
    expect(await checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: 20 }]);
  });

  it('outage soon after start (collected 40 min, stopped): low percentage', async () => {
    const { checks } = make({ good: 10, firsts: { m1: at(20) } });
    // 2 tags x 40 min = 80 expected; 10 good -> 12.5 %
    expect(await checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: 12.5 }]);
  });

  it('a mature site with a meter that never reported: that meter is 0 %, not hidden', async () => {
    const { checks } = make({
      devices: ['m1', 'm2'],
      good: 120,
      firsts: { m1: at(-5000) },
    });
    expect(await checks.dataHealth('s', ['m1', 'm2'], now)).toEqual([
      { deviceId: 'm1', pct: 100 },
      { deviceId: 'm2', pct: 0 },
    ]);
  });

  it('a meter without analog tags stays null', async () => {
    const { checks } = make({ tags: 0, firsts: { m1: at(-5000) } });
    expect(await checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: null }]);
  });
});
