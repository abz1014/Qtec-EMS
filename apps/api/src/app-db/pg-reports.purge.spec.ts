import { Logger } from '@nestjs/common';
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
  let calls = 0;
  const db = {
    left: files,
    sizes,
    execute: async (_sql: string, [, limit]: [Date, number]) => {
      // a wrong step size must fail the test, not run it for ever
      if (++calls > 1000) throw new Error('the clean-up does not end');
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
    let healthy = false;
    const db = database(20, () => (healthy || db.left > 10 ? 24 : 0));
    expect((await cleanUp(db)).counts).toEqual({ runs: 10 });
    expect(db.left).toBe(10);
    // still failing and nothing to report: the job logs it
    await expect(cleanUp(db)).rejects.toThrow('statement timeout');
    healthy = true;
    expect((await cleanUp(db)).counts).toEqual({ runs: 10 });
    expect(db.left).toBe(0);
  });

  it('a later batch that fails at once: the earlier batches are still reported', async () => {
    const warn = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    // the 51st file can never be deleted
    const db = database(120, () => Math.max(0, db.left - 70));
    expect((await cleanUp(db)).counts).toEqual({ runs: 50 });
    expect(db.left).toBe(70);
    expect(warn).toHaveBeenCalledWith(
      'report clean-up stopped after 50 files: canceling statement due to statement timeout',
    );
    warn.mockRestore();
  });

  it('says what went wrong when it goes on one file at a time, and when it stops early', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const db = database(20, () => (db.left > 10 ? 24 : 0));
    await cleanUp(db);
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      'report clean-up goes on one file at a time: canceling statement due to statement timeout',
      'report clean-up stopped after 10 files of this batch: canceling statement due to statement timeout',
    ]);
    warn.mockRestore();
  });
});
