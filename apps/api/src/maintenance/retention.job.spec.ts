import { AuditRepository } from '../app-db/app.repositories';
import { AuditService } from '../auth/audit.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { nextRetentionRun, RetentionJob, retentionJobDisabled } from './retention.job';
import { ReportRunRepository } from '../app-db/reports.repositories';
import {
  AuditRetentionTarget,
  ReportRetentionTarget,
  type RetentionTarget,
} from './retention.targets';

describe('nextRetentionRun (02:00 PKT = 21:00 UTC the day before)', () => {
  const next = (iso: string) => nextRetentionRun(new Date(iso)).toISOString();

  it('runs later the same UTC day when 21:00 UTC has not come yet', () => {
    expect(next('2026-12-09T10:00:00.000Z')).toBe('2026-12-09T21:00:00.000Z');
    expect(next('2026-12-09T20:59:59.999Z')).toBe('2026-12-09T21:00:00.000Z');
  });

  it('is strictly after now: at exactly 02:00 PKT the next run is a day later', () => {
    expect(next('2026-12-09T21:00:00.000Z')).toBe('2026-12-10T21:00:00.000Z');
  });

  it('rolls over the UTC day boundary: 03:00 PKT on the 10th waits for 02:00 PKT on the 11th', () => {
    expect(next('2026-12-09T22:00:00.000Z')).toBe('2026-12-10T21:00:00.000Z');
    expect(next('2026-12-09T23:59:59.999Z')).toBe('2026-12-10T21:00:00.000Z');
    expect(next('2026-12-10T00:00:00.000Z')).toBe('2026-12-10T21:00:00.000Z');
  });

  it('crosses a month and year boundary', () => {
    expect(next('2026-12-31T22:00:00.000Z')).toBe('2027-01-01T21:00:00.000Z');
    expect(next('2026-12-31T05:00:00.000Z')).toBe('2026-12-31T21:00:00.000Z');
    expect(next('2028-02-28T22:00:00.000Z')).toBe('2028-02-29T21:00:00.000Z');
  });

  it('is always 02:00 in Asia/Karachi', () => {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    for (const iso of ['2026-03-01T00:00:00Z', '2026-07-15T13:13:13Z', '2026-12-31T21:30:00Z']) {
      expect(fmt.format(nextRetentionRun(new Date(iso)))).toBe('02:00');
    }
  });
});

describe('retentionJobDisabled', () => {
  it('is off for RETENTION_JOB=off (and 0, false, no), on otherwise', () => {
    for (const v of ['off', 'OFF', ' off ', '0', 'false', 'no']) {
      expect(retentionJobDisabled({ RETENTION_JOB: v })).toBe(true);
    }
    for (const v of [undefined, '', 'on', '1']) {
      expect(retentionJobDisabled({ RETENTION_JOB: v })).toBe(false);
    }
  });
});

describe('RetentionJob', () => {
  const recorded: unknown[] = [];
  const audit = {
    record: jest.fn(async (_req: unknown, e: unknown) => void recorded.push(e)),
  } as unknown as AuditService;
  const target = (name: string, run: RetentionTarget['run']): RetentionTarget => ({
    name,
    auditAction: 'alarm_purge',
    run,
  });
  const NOW = new Date('2026-12-09T12:00:00.000Z');

  beforeEach(() => {
    recorded.length = 0;
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('writes one audit row per target with the count, and a failing target does not stop the next', async () => {
    const job = new RetentionJob(
      [
        target('boom', async () => {
          throw new Error('db down');
        }),
        target('alarms', async () => ({
          cutoff: NOW,
          retentionDays: 730,
          counts: { transitions: 2, instances: 1, incidents: 0 },
        })),
      ],
      audit,
    );
    expect(await job.runOnce(NOW)).toEqual({
      alarms: { transitions: 2, instances: 1, incidents: 0 },
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: 'alarm_purge',
      targetType: 'alarms',
      detail: { count: 3, transitions: 2, retentionDays: 730 },
    });
  });

  it('does not start a second run while one is in progress', async () => {
    let release: () => void = () => undefined;
    const run = jest.fn(
      () =>
        new Promise<null>((resolve) => {
          release = () => resolve(null);
        }),
    );
    const job = new RetentionJob([target('slow', run)], audit);
    const first = job.runOnce(NOW);
    expect(await job.runOnce(NOW)).toEqual({});
    release();
    await first;
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('starts no timer when RETENTION_JOB=off, and a timer otherwise', () => {
    jest.useFakeTimers();
    const prev = process.env.RETENTION_JOB;
    try {
      process.env.RETENTION_JOB = 'off';
      const off = new RetentionJob([], audit);
      off.onModuleInit();
      expect(jest.getTimerCount()).toBe(0);

      delete process.env.RETENTION_JOB;
      const on = new RetentionJob([], audit);
      on.onModuleInit();
      expect(jest.getTimerCount()).toBe(1);
      on.onModuleDestroy();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.RETENTION_JOB;
      else process.env.RETENTION_JOB = prev;
      jest.useRealTimers();
    }
  });
});

describe('AuditRetentionTarget (B4.5)', () => {
  const NOW = new Date('2026-12-09T12:00:00.000Z');
  const build = (days: number | null) => {
    const purge = jest.fn(async () => 5);
    const get = jest.fn(async () => days);
    const target = new AuditRetentionTarget(
      { purge } as unknown as AuditRepository,
      { get } as unknown as SystemSettingsService,
    );
    return { target, purge, get };
  };

  it('is audited as audit_purge', () => {
    expect(build(null).target).toMatchObject({ name: 'audit', auditAction: 'audit_purge' });
  });

  it('does nothing while audit_retention_days is null (the default)', async () => {
    const { target, purge, get } = build(null);
    expect(await target.run(NOW)).toBeNull();
    expect(get).toHaveBeenCalledWith('audit_retention_days');
    expect(purge).not.toHaveBeenCalled();
  });

  it('purges events older than the cut-off, in batches of at most 5000', async () => {
    const { target, purge } = build(365);
    const out = await target.run(NOW);
    expect(out).toEqual({
      cutoff: new Date('2025-12-09T12:00:00.000Z'),
      retentionDays: 365,
      counts: { events: 5 },
    });
    expect(purge).toHaveBeenCalledWith(new Date('2025-12-09T12:00:00.000Z'), 5000);
  });
});

describe('ReportRetentionTarget (B5.9)', () => {
  const NOW = new Date('2026-12-09T12:00:00.000Z');

  it('cuts off at report_retention_days, so setting 30 deletes files older than 30 days', async () => {
    const purge = jest.fn(async () => 0);
    const get = jest.fn(async () => 30);
    const target = new ReportRetentionTarget(
      { purge } as unknown as ReportRunRepository,
      { get } as unknown as SystemSettingsService,
    );
    const out = await target.run(NOW);
    expect(get).toHaveBeenCalledWith('report_retention_days');
    expect(out.retentionDays).toBe(30);
    expect(purge).toHaveBeenCalledWith(new Date('2026-11-09T12:00:00.000Z'), 50);
  });
});
