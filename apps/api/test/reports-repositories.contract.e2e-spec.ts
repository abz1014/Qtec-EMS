import { randomBytes } from 'node:crypto';
import { REPORT_MAX_FILE_BYTES } from '@qtech-ems/contracts';
import { REPORT_PURGE_BATCH_SIZE } from '../src/app-db/reports.repositories';
import { ReportsCtx, newRunId, reportsEngines } from './reports-engines';

/**
 * Contract for app.report_run (migration 0015, B5.2): the same assertions run on every engine. PostgreSQL always
 * runs (DATABASE_URL); SQL Server runs with MSSQL_TEST_URL, and REQUIRE_MSSQL=1 makes a missing URL fail.
 */
const T0 = new Date('2026-12-01T10:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const PARAMS = JSON.stringify({ template: 'energy_usage', period: 'last_30d', sources: [] });

describe.each(reportsEngines)('report run repository contract: $name', ({ setup }) => {
  let c: ReportsCtx;
  let alice: string;
  let bob: string;

  beforeAll(async () => {
    c = await setup();
    alice = (
      await c.users.create({
        username: 'alice',
        displayName: 'Ålice Ünï',
        role: 'admin',
        passwordHash: 'h1',
      })
    ).id;
    bob = (
      await c.users.create({
        username: 'bob',
        displayName: 'Bob',
        role: 'viewer',
        passwordHash: 'h2',
      })
    ).id;
  });
  afterAll(async () => {
    await c?.teardown();
  });

  const queue = async (userId: string, when: Date, template: 'energy_usage' | 'co2' = 'co2') => {
    const id = newRunId();
    await c.runs.create({
      id,
      siteId: 's1',
      template,
      format: 'csv',
      params: PARAMS,
      requestedBy: userId,
      requestedAt: when,
    });
    return id;
  };

  it('lifecycle: queued, running, done with the file; the status guards hold', async () => {
    const id = await queue(alice, at(0), 'energy_usage');
    expect(await c.runs.get(id)).toMatchObject({
      id,
      siteId: 's1',
      template: 'energy_usage',
      format: 'csv',
      status: 'queued',
      params: PARAMS,
      error: null,
      requestedBy: alice,
      requestedByName: 'Ålice Ünï',
      startedAt: null,
      finishedAt: null,
      fileName: null,
      fileSize: null,
    });
    expect((await c.runs.get(id))!.requestedAt.getTime()).toBe(at(0).getTime());
    expect(await c.runs.getFile(id)).toBeNull();

    await c.runs.markRunning(id, at(1));
    const running = (await c.runs.get(id))!;
    expect(running.status).toBe('running');
    expect(running.startedAt!.getTime()).toBe(at(1).getTime());
    await c.runs.markRunning(id, at(9)); // not queued any more: left alone
    expect((await c.runs.get(id))!.startedAt!.getTime()).toBe(at(1).getTime());

    const bytes = Buffer.from('Period,kWh\r\n2026-12-01,12.5\r\n', 'utf8');
    await c.runs.markDone(
      id,
      { fileName: 'energy-usage.csv', fileSize: bytes.length, bytes },
      at(2),
    );
    const done = (await c.runs.get(id))!;
    expect(done).toMatchObject({
      status: 'done',
      error: null,
      fileName: 'energy-usage.csv',
      fileSize: bytes.length,
    });
    expect(done.finishedAt!.getTime()).toBe(at(2).getTime());
    const file = await c.runs.getFile(id);
    expect(file!.fileName).toBe('energy-usage.csv');
    expect(file!.bytes.equals(bytes)).toBe(true);

    await c.runs.markFailed(id, 'too late', at(3)); // done is final
    expect((await c.runs.get(id))!.status).toBe('done');
    expect(await c.runs.get(newRunId())).toBeNull();
  });

  it('failed: the error is stored (cut to 500 characters) and the run has no file', async () => {
    const id = await queue(alice, at(10));
    await c.runs.markFailed(id, 'x'.repeat(900) + 'é', at(11));
    const r = (await c.runs.get(id))!;
    expect(r.status).toBe('failed');
    expect(r.error).toBe('x'.repeat(500));
    expect(r.finishedAt!.getTime()).toBe(at(11).getTime());
    expect(await c.runs.getFile(id)).toBeNull();
    await c.runs.markRunning(id, at(12)); // a failed run does not restart
    expect((await c.runs.get(id))!.status).toBe('failed');
  });

  it('a 20 MiB file is stored and read back byte-equal; 20 MiB + 1 is rejected', async () => {
    const id = await queue(bob, at(20));
    const bytes = randomBytes(REPORT_MAX_FILE_BYTES);
    await c.runs.markRunning(id, at(21));
    await c.runs.markDone(id, { fileName: 'big.xlsx', fileSize: bytes.length, bytes }, at(22));
    const run = (await c.runs.get(id))!;
    expect(run.fileSize).toBe(REPORT_MAX_FILE_BYTES);
    const back = await c.runs.getFile(id);
    expect(back!.bytes.length).toBe(REPORT_MAX_FILE_BYTES);
    expect(back!.bytes.equals(bytes)).toBe(true);

    const id2 = await queue(bob, at(23));
    const tooBig = Buffer.alloc(REPORT_MAX_FILE_BYTES + 1, 7);
    await expect(
      c.runs.markDone(
        id2,
        { fileName: 'big.xlsx', fileSize: tooBig.length, bytes: tooBig },
        at(24),
      ),
    ).rejects.toThrow();
    expect((await c.runs.get(id2))!.status).toBe('queued');
    expect(await c.runs.getFile(id2)).toBeNull();
  });

  it('list* never reads the file bytes (query spy), newest first, paged, own vs all', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await queue(alice, at(100 + i)));
    const bobRun = await queue(bob, at(103));
    const bytes = Buffer.from('a,b\r\n');
    await c.runs.markDone(ids[0]!, { fileName: 'a.csv', fileSize: bytes.length, bytes }, at(104));

    c.clearQueries();
    const own = await c.runs.listOwn(alice, { limit: 3, offset: 0 });
    const all = await c.runs.listAll({ limit: 200, offset: 0 });
    const got = await c.runs.get(ids[0]!);
    const listSql = c.queryTexts();
    expect(listSql.length).toBeGreaterThanOrEqual(3);
    for (const text of listSql) expect(text).not.toMatch(/file_bytes/i);
    expect(got!.fileSize).toBe(bytes.length);

    expect(own.map((r) => r.id)).toEqual([ids[2], ids[1], ids[0]]);
    expect(own.every((r) => r.requestedBy === alice && r.requestedByName === 'Ålice Ünï')).toBe(
      true,
    );
    expect(all[0]!.id).toBe(bobRun); // newest requested_at first
    expect(all.map((r) => r.requestedAt.getTime())).toEqual(
      [...all.map((r) => r.requestedAt.getTime())].sort((a, b) => b - a),
    );
    expect(all.some((r) => r.requestedBy === bob)).toBe(true);
    expect(own).not.toContain(undefined);
    const page2 = await c.runs.listOwn(alice, { limit: 2, offset: 1 });
    expect(page2.map((r) => r.id)).toEqual([ids[1], ids[0]]);
    expect(await c.runs.listOwn(alice, { limit: 5, offset: 9999 })).toEqual([]);
    await expect(c.runs.listAll({ limit: 0, offset: 0 })).rejects.toThrow();
    await expect(c.runs.listOwn(alice, { limit: 201, offset: 0 })).rejects.toThrow();
    await expect(c.runs.listOwn(alice, { limit: 5, offset: -1 })).rejects.toThrow();

    // keyset paging (B5.4e): `before` is the last run of the previous page; a tie on requested_at goes by id
    const tieA = await queue(alice, at(200));
    const tieB = await queue(alice, at(200));
    const [hi, lo] = tieA > tieB ? [tieA, tieB] : [tieB, tieA];
    const keyset = (id: string, when: Date) => ({ requestedAt: when, id });
    const after = await c.runs.listOwn(alice, {
      limit: 2,
      offset: 0,
      before: keyset(hi, at(200)),
    });
    expect(after.map((r) => r.id)).toEqual([lo, ids[2]]);
    const allAfter = await c.runs.listAll({ limit: 1, offset: 0, before: keyset(lo, at(200)) });
    expect(allAfter[0]!.requestedAt.getTime()).toBeLessThan(at(200).getTime());
  });

  it('countToday counts the user requested_at >= dayStart (the boundary is inclusive)', async () => {
    const dayStart = new Date('2026-12-05T00:00:00+05:00');
    const day = (ms: number) => new Date(dayStart.getTime() + ms);
    const before = await c.runs.countToday(bob, dayStart);
    await queue(bob, day(-1)); // one ms before midnight
    expect(await c.runs.countToday(bob, dayStart)).toBe(before);
    await queue(bob, day(0));
    await queue(bob, day(3_600_000));
    expect(await c.runs.countToday(bob, dayStart)).toBe(before + 2);
    const a = await c.runs.countToday(alice, dayStart);
    expect(a).toBe(0);
  });

  it('sweepInterrupted fails the queued and running runs only', async () => {
    const q = await queue(alice, at(200));
    const r = await queue(alice, at(201));
    await c.runs.markRunning(r, at(202));
    const d = await queue(alice, at(203));
    await c.runs.markDone(d, { fileName: 'd.csv', fileSize: 1, bytes: Buffer.from('d') }, at(204));
    const swept = await c.runs.sweepInterrupted(
      'Interrupted by an API restart. Run it again.',
      at(205),
    );
    expect(swept).toBeGreaterThanOrEqual(2);
    for (const id of [q, r]) {
      const x = (await c.runs.get(id))!;
      expect(x.status).toBe('failed');
      expect(x.error).toBe('Interrupted by an API restart. Run it again.');
      expect(x.finishedAt!.getTime()).toBe(at(205).getTime());
    }
    expect((await c.runs.get(d))!.status).toBe('done');
    expect(await c.runs.sweepInterrupted('again', at(206))).toBe(0);
  });

  it('listUnfinishedBefore lists queued and running runs older than the cutoff, oldest first, without finished ones', async () => {
    const q = await queue(alice, at(300));
    const r = await queue(alice, at(301));
    await c.runs.markRunning(r, at(302));
    const d = await queue(alice, at(303));
    await c.runs.markDone(d, { fileName: 'd.csv', fileSize: 1, bytes: Buffer.from('d') }, at(304));
    const late = await queue(alice, at(400));
    const got = (await c.runs.listUnfinishedBefore(at(350), 200)).map((x) => x.id);
    expect(got).toEqual(expect.arrayContaining([q, r]));
    expect(got).not.toContain(d);
    expect(got).not.toContain(late);
    expect(got.indexOf(q)).toBeLessThan(got.indexOf(r));
    expect(await c.runs.listUnfinishedBefore(at(350), 1)).toHaveLength(1);
    await c.runs.sweepInterrupted('cleanup', at(500));
  });

  it('purge deletes in batches of 50 (120 old rows take 3 batches) and refuses a batch outside 1 to 50', async () => {
    expect(REPORT_PURGE_BATCH_SIZE).toBe(50);
    const old = new Date('2020-01-01T00:00:00Z');
    const keep = new Date('2020-02-01T00:00:00Z');
    const ids: string[] = [];
    for (let i = 0; i < 120; i++) {
      const id = await queue(alice, new Date(old.getTime() + i * 1000));
      ids.push(id);
      await c.runs.markFailed(id, 'old', at(0)); // finished runs only are purged
    }
    const fresh = await queue(alice, keep);
    const cutoff = new Date('2020-01-15T00:00:00Z');

    await expect(c.runs.purge(cutoff, REPORT_PURGE_BATCH_SIZE + 1)).rejects.toThrow(RangeError);
    await expect(c.runs.purge(cutoff, 0)).rejects.toThrow(RangeError);
    await expect(c.runs.purge(cutoff, 1.5)).rejects.toThrow(RangeError);
    // queued and running runs are never purged, however old
    const running = await queue(alice, new Date(old.getTime() - 5000));
    await c.runs.markRunning(running, at(0));
    const stillQueued = await queue(alice, new Date(old.getTime() - 4000));
    const oldCount = async () => (await c.countRunsBefore(cutoff)) - 2; // minus the two protected runs
    expect(await oldCount()).toBe(120);

    const batches: number[] = [];
    for (;;) {
      const n = await c.runs.purge(cutoff, REPORT_PURGE_BATCH_SIZE);
      batches.push(n);
      // oldest first: after the first batch the 50th is gone and the 51st is still there
      if (batches.length === 1)
        expect([await c.runs.get(ids[49]!), (await c.runs.get(ids[50]!))?.id]).toEqual([
          null,
          ids[50],
        ]);
      if (n < REPORT_PURGE_BATCH_SIZE) break;
    }
    expect(batches).toEqual([50, 50, 20]);
    expect(await oldCount()).toBe(0);
    expect(await c.runs.get(fresh)).not.toBeNull(); // newer than the cut-off: kept
    expect((await c.runs.get(running))!.status).toBe('running');
    expect((await c.runs.get(stillQueued))!.status).toBe('queued');
    expect(await c.runs.purge(cutoff, REPORT_PURGE_BATCH_SIZE)).toBe(0);
  });

  it('deleting a user deletes their runs and files; other users and audit rows stay', async () => {
    const carol = (
      await c.users.create({
        username: 'carol',
        displayName: 'Carol',
        role: 'viewer',
        passwordHash: 'h3',
      })
    ).id;
    const mine = await queue(carol, at(300));
    await c.runs.markDone(
      mine,
      { fileName: 'c.csv', fileSize: 3, bytes: Buffer.from('c,c') },
      at(301),
    );
    const others = await queue(bob, at(302));
    await c.audit.record({
      action: 'report_run',
      actorId: carol,
      actorName: 'carol',
      targetType: 'report_run',
      targetId: mine,
      ip: '10.0.0.1',
    });
    const auditBefore = await c.count('audit_event');

    await c.removeUser(carol);
    expect(await c.runs.get(mine)).toBeNull();
    expect(await c.runs.getFile(mine)).toBeNull();
    expect(await c.runs.get(others)).not.toBeNull();
    expect(await c.count('audit_event')).toBe(auditBefore); // audit rows carry no FK
  });

  it('the database CHECK on file_bytes rejects 20 MiB + 1 when the JS assert is bypassed', async () => {
    const id = await queue(alice, at(450));
    await expect(
      c.setFileBytesRaw(id, Buffer.alloc(REPORT_MAX_FILE_BYTES + 1, 1)),
    ).rejects.toThrow();
    await c.setFileBytesRaw(id, Buffer.alloc(REPORT_MAX_FILE_BYTES, 1)); // the limit itself is accepted
  });

  it('the database refuses a bad template, format, status, error length, file size and requester', async () => {
    const good = {
      id: newRunId(),
      site_id: 's1',
      template: 'co2',
      format: 'csv',
      status: 'queued',
      params: '{}',
      requested_by: alice,
      requested_at: at(400),
    };
    await c.insertRaw('report_run', good);
    await expect(
      c.insertRaw('report_run', { ...good, id: newRunId(), template: 'nope' }),
    ).rejects.toThrow();
    await expect(
      c.insertRaw('report_run', { ...good, id: newRunId(), format: 'doc' }),
    ).rejects.toThrow();
    await expect(
      c.insertRaw('report_run', { ...good, id: newRunId(), status: 'weird' }),
    ).rejects.toThrow();
    await expect(
      c.insertRaw('report_run', { ...good, id: newRunId(), error: 'e'.repeat(501) }),
    ).rejects.toThrow();
    await expect(
      c.insertRaw('report_run', { ...good, id: newRunId(), file_size: REPORT_MAX_FILE_BYTES + 1 }),
    ).rejects.toThrow();
    await expect(
      c.insertRaw('report_run', { ...good, id: newRunId(), file_size: -1 }),
    ).rejects.toThrow();
    await expect(
      c.insertRaw('report_run', { ...good, id: newRunId(), requested_by: newRunId() }), // no such user
    ).rejects.toThrow();
    await c.insertRaw('report_run', { ...good, id: newRunId(), error: 'e'.repeat(500) }); // the limit itself
  });
});
