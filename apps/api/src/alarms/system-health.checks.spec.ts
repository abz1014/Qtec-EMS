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
    /** Minutes since the collector first started (default 2: just installed). */
    collectorAgo?: number;
    /** Minutes since each device was enabled (default: not known). */
    enabledAgo?: Record<string, number>;
  }) => {
    const devices = opts.devices ?? ['m1'];
    const repo = {
      analogTagCounts: jest.fn().mockResolvedValue(
        devices.map((d) => ({
          device_id: d,
          tags: opts.tags ?? 2,
          enabled_at:
            opts.enabledAgo?.[d] === undefined ? null : new Date(now - opts.enabledAgo[d] * 60_000),
        })),
      ),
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
      collectorStatus: jest.fn().mockResolvedValue({
        db_now: new Date(now),
        first_started_at: new Date(now - (opts.collectorAgo ?? 2) * 60_000),
        beat_age_s: 5,
      }),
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

  it('15 minutes with no reading at all: 0 %, so the data-health alarm fires; before that it is unknown', async () => {
    const before = make({ collectorAgo: 14 });
    expect(await before.checks.dataHealth('s', ['m1'], now)).toEqual([
      { deviceId: 'm1', pct: null },
    ]);
    const after = make({ collectorAgo: 15 });
    expect(await after.checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: 0 }]);
  });

  it('a newly enabled meter on a mature site: unknown for 15 minutes, then 0 % (owner answer 41)', async () => {
    const mk = (enabledAgo: number) =>
      make({
        devices: ['old', 'new'],
        good: 0,
        firsts: { old: at(-5000) },
        collectorAgo: 5000,
        enabledAgo: { new: enabledAgo },
      });
    const inGrace = await mk(10).checks.dataHealth('s', ['new'], now);
    expect(inGrace).toEqual([{ deviceId: 'new', pct: null }]);
    const late = await mk(16).checks.dataHealth('s', ['new'], now);
    expect(late).toEqual([{ deviceId: 'new', pct: 0 }]);
  });

  it('a meter switched off and on again is judged from its enabled_at, not over its off-time (M1)', async () => {
    const { checks } = make({
      devices: ['m1'],
      good: 28,
      tags: 1,
      firsts: { m1: at(-5000) },
      collectorAgo: 5000,
      enabledAgo: { m1: 30 },
    });
    expect(await checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: 93.33 }]);
  });

  it('a new meter that never reports is judged from its enabled_at (not the whole hour)', async () => {
    const mk = make({
      devices: ['old', 'new'],
      tags: 1,
      good: 0,
      firsts: { old: at(-5000) },
      collectorAgo: 5000,
      enabledAgo: { new: 30 },
    });
    // 0 good of 30 expected minutes = 0 %; either way 0, so check the window through a meter with partial data
    expect(await mk.checks.dataHealth('s', ['new'], now)).toEqual([{ deviceId: 'new', pct: 0 }]);
    const part = make({
      devices: ['m1'],
      tags: 1,
      good: 15,
      firsts: { m1: at(-5000) },
      collectorAgo: 5000,
      enabledAgo: { m1: 30 },
    });
    expect(await part.checks.dataHealth('s', ['m1'], now)).toEqual([{ deviceId: 'm1', pct: 50 }]);
  });
});
