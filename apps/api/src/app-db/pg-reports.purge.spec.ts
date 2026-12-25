import type { SystemSettingsService } from '../settings/system-settings.service';
import { ReportRetentionTarget } from '../maintenance/retention.targets';
import type { AppDbService } from './app-db.service';
import { PgReportRunRepository } from './pg-reports.repositories';

/**
 * A database of `files` old report files whose DELETE ends at the server's limit when one statement takes more than
 * `perStatement` of them (measured: 50 files of 20 MB need 20 s, the limit is 10 s).
 */
function database(files: number, perStatement: () => number) {
  const sizes: number[] = [];
  const db = {
    left: files,
    sizes,
    execute: async (_sql: string, [, limit]: [Date, number]) => {
      const n = Math.min(limit, db.left);
      if (n > perStatement()) throw new Error('canceling statement due to statement timeout');
      db.left -= n;
      sizes.push(n);
      return n;
    },
  };
  return db;
}
const cleanUp = (db: ReturnType<typeof database>) =>
  new ReportRetentionTarget(new PgReportRunRepository(db as unknown as AppDbService), {
    get: async () => 90,
  } as unknown as SystemSettingsService).run(new Date('2026-12-25T21:00:00Z'));

describe('the nightly clean-up of report files', () => {
  it('goes through 120 big files in small statements', async () => {
    const db = database(120, () => 24);
    expect((await cleanUp(db)).counts).toEqual({ runs: 120 });
    expect(db.left).toBe(0);
    expect(Math.max(...db.sizes)).toBe(5);
  });

  it('on a disk too slow for five files takes them one at a time', async () => {
    const db = database(12, () => 1);
    expect((await cleanUp(db)).counts).toEqual({ runs: 12 });
  });

  it('a step that fails: what went is reported, and the next night goes on', async () => {
    let limit = 24;
    const db = database(20, () => (db.left > 10 ? limit : 0));
    expect((await cleanUp(db)).counts).toEqual({ runs: 10 });
    expect(db.left).toBe(10);
    // still failing and nothing to report: the job logs it
    await expect(cleanUp(db)).rejects.toThrow('statement timeout');
    limit = 24;
    const healthy = database(db.left, () => limit);
    expect((await cleanUp(healthy)).counts).toEqual({ runs: 10 });
  });
});
