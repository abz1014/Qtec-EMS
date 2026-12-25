import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  REPORT_MAX_FILE_BYTES,
  REPORT_TEMPLATE_IDS,
  SESSION_COOKIE,
  type ReportRunDto,
  type Role,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AppDbService } from '../src/app-db/app-db.service';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { REPORT_PURGE_BATCH_SIZE, ReportRunRepository } from '../src/app-db/reports.repositories';
import { AuditService } from '../src/auth/audit.service';
import type { AuthUser } from '../src/auth/auth.guard';
import { hashToken } from '../src/auth/auth.service';
import { DbService } from '../src/db/db.service';
import { withQuerySignal } from '../src/db/query-cancel';
import { RetentionJob } from '../src/maintenance/retention.job';
import { ReportRetentionTarget } from '../src/maintenance/retention.targets';
import { ReportPortsService } from '../src/reports/report-ports.service';
import { RESTART_TEXT, ReportError, ReportRateLimitError } from '../src/reports/report.model';
import { STALE_RUN_TEXT } from '../src/reports/report-runner.service';
import {
  PREVIEW_TOO_LARGE_TEXT,
  PREVIEW_USER_BUSY_TEXT,
  RUN_TOO_MANY_ROWS_TEXT,
  ReportsService,
} from '../src/reports/reports.service';
import type { SystemSettingsService } from '../src/settings/system-settings.service';
import { fakePorts, params as fixtureParams } from '../src/reports/templates/template.fixtures';
import { Fixture, createFixture } from './db-fixture';
import { ReportsCtx, reportsEngines } from './reports-engines';

/**
 * B5.4e: the reports module. Part 1 runs the lifecycle, ownership, caps, restart sweep, row cap and retention
 * through `ReportsService` on every engine (PostgreSQL always; SQL Server with MSSQL_TEST_URL, REQUIRE_MSSQL=1 in the
 * api-ci job app-mssql makes a missing URL fail), with fake data ports: the API itself serves PostgreSQL only.
 * Part 2 drives the real HTTP API on PostgreSQL: routes, headers, every template, previews and their cancel.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const until = async (ok: () => Promise<boolean>, ms = 15_000, step = 50): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, step));
  }
  throw new Error('condition not met in time');
};
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
const DAY_MS = 86_400_000;

// ====================================================================================================== part 1

describe.each(reportsEngines)('reports service lifecycle: $name', ({ setup }) => {
  let c: ReportsCtx;
  let svc: ReportsService;
  let gate: Promise<void> | null = null;
  let failWith: Error | null = null;
  const users: Record<'alice' | 'bob' | 'eve', AuthUser> = {} as never;

  const mk = (id: string, username: string, role: Role): AuthUser => ({
    id,
    username,
    displayName: username,
    role,
  });
  const body = (over: Record<string, unknown> = {}) => ({
    params: { ...fixtureParams(), ...over },
    format: 'csv',
  });

  beforeAll(async () => {
    c = await setup();
    const alice = await c.users.create({
      username: 'alice',
      displayName: 'Alice',
      role: 'viewer',
      passwordHash: 'h',
    });
    const bob = await c.users.create({
      username: 'bob',
      displayName: 'Bob',
      role: 'viewer',
      passwordHash: 'h',
    });
    const eve = await c.users.create({
      username: 'eve',
      displayName: 'Eve',
      role: 'engineer',
      passwordHash: 'h',
    });
    users.alice = mk(alice.id, 'alice', 'viewer');
    users.bob = mk(bob.id, 'bob', 'viewer');
    users.eve = mk(eve.id, 'eve', 'engineer');
    const base = fakePorts();
    const ports = {
      ...base,
      hierarchy: async (id: string | undefined, signal: AbortSignal) => {
        if (gate) await gate;
        if (failWith) throw failWith;
        return base.hierarchy(id, signal);
      },
    };
    svc = new ReportsService(c.runs as ReportRunRepository, new AuditService(c.audit), ports, {
      resolveSite: async (s) => s ?? 's1',
    });
    await svc.onModuleInit();
  });
  afterAll(async () => {
    await svc?.onModuleDestroy();
    await c?.teardown();
  });
  afterEach(async () => {
    gate = null;
    failWith = null;
    await svc.idle();
  });

  const audits = async () =>
    (await c.audit.list({ actions: ['report_run', 'report_purge'], limit: 500 })).map((a) => ({
      action: a.action,
      targetId: a.targetId,
      detail: a.detail as Record<string, unknown>,
    }));

  it('queues, runs to done and serves the CSV; the queued audit row is written with the run', async () => {
    const run = await svc.submit(users.alice, body(), null);
    expect(run).toMatchObject({ format: 'csv', requestedBy: users.alice.id });
    expect(['queued', 'running', 'done']).toContain(run.status); // the fake ports are instant
    await svc.idle();
    const done = await svc.get(users.alice, run.id);
    expect(done.status).toBe('done');
    expect(done.fileName).toMatch(/^[a-z0-9.-]+$/);
    expect(done.startedAt).not.toBeNull();
    const f = await svc.file(users.alice, run.id);
    expect(f.bytes.subarray(0, 3).equals(BOM)).toBe(true);
    expect(f.contentType).toMatch(/^text\/csv/);
    const rows = (await audits()).filter((a) => a.targetId === run.id);
    expect(rows.map((r) => r.detail.outcome)).toEqual(['queued']);
    expect(rows[0]!.detail).toMatchObject({
      template: 'energy_usage',
      format: 'csv',
      sourceCount: 0,
    });
  });

  it('another user gets 404 for a queued run (not 409) on the run and its file; the owner gets 409', async () => {
    const g = deferred();
    gate = g.promise;
    await svc.submit(users.alice, body(), null); // takes the runner (blocked on the gate)
    const queued = await svc.submit(users.alice, body(), null);
    expect(queued.status).toBe('queued');
    await expect(svc.get(users.bob, queued.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.file(users.bob, queued.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.file(users.bob, 'no-such-run')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.file(users.alice, queued.id)).rejects.toBeInstanceOf(ConflictException);
    expect((await svc.get(users.eve, queued.id)).id).toBe(queued.id); // reports.read.all
    // queued, then running, then done is visible
    await until(async () => (await svc.get(users.alice, queued.id)).status === 'queued');
    g.resolve();
    await svc.idle();
    expect((await svc.get(users.alice, queued.id)).status).toBe('done');
  });

  it('own runs for a viewer, every run for an engineer, newest first, paged with before', async () => {
    const mine = await svc.list(users.bob, { limit: 50 });
    expect(mine.every((r) => r.requestedBy === users.bob.id)).toBe(true);
    const all = await svc.list(users.eve, { limit: 100 });
    expect(new Set(all.map((r) => r.requestedBy)).size).toBeGreaterThan(0);
    const times = all.map((r) => Date.parse(r.requestedAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(all.length).toBeGreaterThanOrEqual(3);
    const p1 = await svc.list(users.eve, { limit: 2 });
    const p2 = await svc.list(users.eve, { limit: 2, before: p1[1]!.id });
    expect(p2.map((r) => r.id)).toEqual(all.slice(2, 4).map((r) => r.id));
    expect(await svc.list(users.bob, { limit: 2, before: all[0]!.id })).toEqual([]); // not visible: nothing
  });

  it('a failing template gives failed with its text and a failed report_run audit row', async () => {
    failWith = new ReportError('Planned failure text');
    const run = await svc.submit(users.bob, body(), null);
    await svc.idle();
    const r = await svc.get(users.bob, run.id);
    expect(r).toMatchObject({ status: 'failed', error: 'Planned failure text', fileName: null });
    await expect(svc.file(users.bob, run.id)).rejects.toBeInstanceOf(NotFoundException);
    const rows = (await audits()).filter((a) => a.targetId === run.id);
    expect(rows.map((x) => x.detail.outcome).sort()).toEqual(['failed', 'queued']);
    expect(rows.find((x) => x.detail.outcome === 'failed')!.detail).toMatchObject({
      error: 'Planned failure text',
    });
  });

  it('a 4th run with 3 queued or running gets a 429 error; the 3 still finish', async () => {
    const g = deferred();
    gate = g.promise;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await svc.submit(users.bob, body(), null)).id);
    const err = await svc.submit(users.bob, body(), null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReportRateLimitError);
    expect((err as ReportRateLimitError).retryAfterSeconds).toBeGreaterThan(0);
    g.resolve();
    await svc.idle();
    for (const id of ids) expect((await svc.get(users.bob, id)).status).toBe('done');
  });

  it('a run stored with params {} is listed and read, with an unknown-period placeholder', async () => {
    const id = '00000000-0000-4000-8000-0000000000b1';
    await c.runs.create({
      id,
      siteId: 's1',
      template: 'co2',
      format: 'csv',
      params: '{}',
      requestedBy: users.bob.id,
      requestedAt: new Date(),
    });
    await c.runs.markFailed(id, 'x', new Date());
    const listed = (await svc.list(users.eve, { limit: 100 })).find((r) => r.id === id);
    expect(listed).toMatchObject({ id, template: 'co2' });
    expect(listed!.params).toMatchObject({ template: 'co2', period: 'custom' });
    expect(listed!.params.from).toBeUndefined();
    expect(await svc.get(users.bob, id)).toMatchObject({ id, status: 'failed' });
  });

  it('a run left queued or running by a database blip is failed before the next admission; a recent one is not', async () => {
    const clock = Date.now(); // the runner's clock is the ports' clock; the fakes' default is a fixed past date
    const fresh = new ReportsService(
      c.runs as ReportRunRepository,
      new AuditService(c.audit),
      fakePorts({ now: clock }),
      { resolveSite: async (s) => s ?? 's1' },
    );
    await fresh.onModuleInit(); // its sweep runs now, so the rows below are made after it
    const mk = (id: string, requestedAt: Date) =>
      c.runs.create({
        id,
        siteId: 's1',
        template: 'co2',
        format: 'csv',
        params: '{}',
        requestedBy: users.alice.id,
        requestedAt,
      });
    const old = '00000000-0000-4000-8000-0000000000c1';
    const old2 = '00000000-0000-4000-8000-0000000000c2';
    const recent = '00000000-0000-4000-8000-0000000000c3';
    await mk(old, new Date(clock - 3 * 3_600_000));
    await mk(old2, new Date(clock - 3 * 3_600_000));
    await c.runs.markRunning(old2, new Date());
    await mk(recent, new Date(clock));
    try {
      await fresh.submit(users.bob, body(), null);
      await fresh.idle();
      for (const id of [old, old2])
        expect(await c.runs.get(id)).toMatchObject({ status: 'failed', error: STALE_RUN_TEXT });
      expect((await c.runs.get(recent))!.status).toBe('queued');
    } finally {
      await c.runs.markFailed(recent, 'test cleanup', new Date());
      await fresh.onModuleDestroy();
    }
  });

  it('a user has one preview at a time (another user still previews); the slot frees afterwards', async () => {
    const pbody = {
      template: 'energy_usage',
      sources: [],
      period: 'custom',
      from: '2026-11-10T00:00:00+05:00',
      to: '2026-11-12T00:00:00+05:00',
      rollup: 'day',
    };
    const g = deferred();
    gate = g.promise;
    const first = svc.preview(users.bob, pbody);
    await new Promise((r) => setTimeout(r, 100));
    const second = await svc.preview(users.bob, pbody).catch((e: unknown) => e);
    const other = svc.preview(users.alice, pbody); // a second user is fine: 2 in all
    g.resolve();
    gate = null;
    await Promise.all([first, other]);
    expect(second).toBeInstanceOf(ReportRateLimitError);
    expect((second as ReportRateLimitError).message).toBe(PREVIEW_USER_BUSY_TEXT);
    await expect(svc.preview(users.bob, pbody)).resolves.toBeDefined();
  });

  it('hourly, 7 days, 200 sources is a 422 with the text and creates no run', async () => {
    const before = await c.count('report_run');
    const sources = Array.from({ length: 200 }, (_, i) => ({ kind: 'device', id: `dev-${i}` }));
    const err = await svc
      .submit(
        users.alice,
        body({
          sources,
          rollup: 'hour',
          from: '2026-12-01T00:00:00+05:00',
          to: '2026-12-08T00:00:00+05:00',
        }),
        null,
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as Error).message).toBe(RUN_TOO_MANY_ROWS_TEXT);
    expect(await c.count('report_run')).toBe(before);
  });

  it('a PDF of 12 sources hourly over 7 days, or 6 sources daily over 366 days, is queued (answer 17)', async () => {
    const src = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ kind: 'device', id: `dev-${i}` }));
    const a = await svc.submit(
      users.alice,
      {
        params: {
          ...fixtureParams(),
          sources: src(12),
          rollup: 'hour',
          from: '2026-12-01T00:00:00+05:00',
          to: '2026-12-08T00:00:00+05:00',
        },
        format: 'pdf',
      },
      null,
    );
    const b = await svc.submit(
      users.alice,
      {
        params: {
          ...fixtureParams(),
          sources: src(6),
          rollup: 'day',
          from: '2025-12-01T00:00:00+05:00',
          to: '2026-12-02T00:00:00+05:00',
        },
        format: 'pdf',
      },
      null,
    );
    expect(a.format).toBe('pdf');
    expect(b.format).toBe('pdf');
    await svc.idle();
  });

  it('pdf and xlsx runs are stored, audited and served like csv (B-4)', async () => {
    const types = {
      pdf: ['application/pdf', '%PDF-'],
      xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'PK'],
    } as const;
    for (const format of ['pdf', 'xlsx'] as const) {
      const run = await svc.submit(users.alice, { ...body(), format }, null);
      expect(run.format).toBe(format);
      await svc.idle();
      const done = await svc.get(users.alice, run.id);
      expect(done.status).toBe('done');
      expect(done.fileName).toMatch(new RegExp(`^[a-z0-9.-]+\\.${format}$`));
      expect(done.fileSize).toBeGreaterThan(0);
      const f = await svc.file(users.alice, run.id);
      expect(f.contentType).toBe(types[format][0]);
      expect(f.bytes.subarray(0, types[format][1].length).toString('latin1')).toBe(
        types[format][1],
      );
      const rows = (await audits()).filter((a) => a.targetId === run.id);
      expect(rows.map((r) => r.detail.outcome)).toEqual(['queued']);
      expect(rows[0]!.detail).toMatchObject({ format });
    }
    expect(svc.templates(90).every((t) => t.formats.join() === 'csv,pdf,xlsx')).toBe(true);
    const err = await svc
      .submit(users.alice, { ...body(), format: 'docx' }, null)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
  });

  it('the restart sweep fails queued and running runs when the module starts', async () => {
    const mkRun = async (id: string) =>
      c.runs.create({
        id,
        siteId: 's1',
        template: 'co2',
        format: 'csv',
        params: '{}',
        requestedBy: users.bob.id,
        requestedAt: new Date(),
      });
    const q = '00000000-0000-4000-8000-0000000000a1';
    const r = '00000000-0000-4000-8000-0000000000a2';
    await mkRun(q);
    await mkRun(r);
    await c.runs.markRunning(r, new Date());
    const fresh = new ReportsService(
      c.runs as ReportRunRepository,
      new AuditService(c.audit),
      fakePorts(),
      { resolveSite: async (s) => s ?? 's1' },
    );
    await fresh.onModuleInit();
    for (const id of [q, r]) {
      expect(await c.runs.get(id)).toMatchObject({ status: 'failed', error: RESTART_TEXT });
    }
  });

  it('the sweep is single-flight: two submits after a failed boot sweep never fail each other', async () => {
    let calls = 0;
    const flaky = Object.create(c.runs) as ReportRunRepository;
    flaky.sweepInterrupted = async (e, at) => {
      calls++;
      if (calls === 1) throw new Error('db down at boot');
      await new Promise((r) => setTimeout(r, 200)); // a slow sweep: a second one would overlap the new runs
      return c.runs.sweepInterrupted(e, at);
    };
    const fresh = new ReportsService(flaky, new AuditService(c.audit), fakePorts(), {
      resolveSite: async (s) => s ?? 's1',
    });
    await fresh.onModuleInit(); // fails and is only logged
    const [a, b] = await Promise.all([
      fresh.submit(users.alice, body(), null),
      fresh.submit(users.bob, body(), null),
    ]);
    await fresh.idle();
    expect(calls).toBe(2); // the failed one and one retry, shared
    for (const r of [a, b]) expect((await fresh.get(users.eve, r.id)).status).toBe('done');
    await fresh.submit(users.alice, body(), null);
    await fresh.idle();
    expect(calls).toBe(2); // no sweep after a successful one
  });

  it('retention: 91 days is purged, 89 days is kept, in batches of 50; one report_purge row; a rerun deletes nothing', async () => {
    const now = new Date('2026-12-10T00:00:00.000Z');
    const mk = async (n: number, ageDays: number, status: 'done' | 'queued') => {
      for (let i = 0; i < n; i++) {
        const id = `00000000-0000-4000-9${String(ageDays).padStart(3, '0')}-${String(i + (status === 'queued' ? 5000 : 0)).padStart(12, '0')}`;
        await c.runs.create({
          id,
          siteId: 's1',
          template: 'co2',
          format: 'csv',
          params: '{}',
          requestedBy: users.alice.id,
          requestedAt: new Date(now.getTime() - ageDays * DAY_MS - i * 1000),
        });
        if (status === 'done')
          await c.runs.markDone(
            id,
            { fileName: 'co2-x.csv', fileSize: 3, bytes: Buffer.from('abc') },
            now,
          );
      }
    };
    await mk(120, 91, 'done');
    await mk(5, 89, 'done');
    await mk(2, 95, 'queued'); // never purged while queued or running
    const target = new ReportRetentionTarget(
      c.runs as ReportRunRepository,
      {
        get: async () => 90,
      } as unknown as SystemSettingsService,
    );
    const purge = jest.spyOn(c.runs, 'purge');
    const job = new RetentionJob([target], new AuditService(c.audit));
    const old = (await c.countRunsBefore(new Date(now.getTime() - 90 * DAY_MS))) - 2;
    const purgeRowsBefore = (await audits()).filter((a) => a.action === 'report_purge').length;
    const out = await job.runOnce(now);
    expect(old).toBeGreaterThanOrEqual(120);
    expect(out['reports']).toEqual({ runs: old });
    expect(purge.mock.calls.map((x) => x[1])).toEqual(Array(Math.ceil((old + 1) / 50)).fill(50));
    expect(REPORT_PURGE_BATCH_SIZE).toBe(50);
    // the 89-day runs and the queued ones are still there
    expect(await c.countRunsBefore(new Date(now.getTime() - 90 * DAY_MS))).toBe(2);
    expect(await c.runs.get('00000000-0000-4000-9089-000000000000')).not.toBeNull();
    const rows = (await audits()).filter((a) => a.action === 'report_purge');
    expect(rows.length - purgeRowsBefore).toBe(1);
    const again = await job.runOnce(now);
    expect(again['reports']).toEqual({ runs: 0 });
    purge.mockRestore();
  });
});

// ====================================================================================================== part 2

describe('reports API on PostgreSQL (B5.4e)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let pg: Client;
  let ports: ReportPortsService;
  let svc: ReportsService;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let gate: Promise<void> | null = null;
  let hierarchyOverride: ((signal: AbortSignal) => Promise<never>) | null = null;

  const call = async (
    who: string,
    method: 'GET' | 'POST',
    url: string,
    body?: unknown,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<{ status: number; body: any; headers: Record<string, any>; raw: Buffer }> => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        cookie: `${SESSION_COOKIE}=${tokens[who]}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    const ct = String(res.headers['content-type'] ?? '');
    return {
      status: res.statusCode,
      body: ct.includes('json') && res.body ? JSON.parse(res.body) : null,
      headers: res.headers,
      raw: res.rawPayload,
    };
  };
  const run = (who: string, over: Record<string, unknown> = {}, format = 'csv') =>
    call(who, 'POST', '/reports/runs', {
      params: {
        template: 'energy_usage',
        sources: [],
        period: 'custom',
        from: '2026-11-10T00:00:00+05:00',
        to: '2026-11-11T00:00:00+05:00',
        rollup: 'day',
        ...over,
      },
      format,
    });
  const waitDone = async (who: string, id: string): Promise<ReportRunDto> => {
    let r: ReportRunDto | undefined;
    await until(async () => {
      r = (await call(who, 'GET', `/reports/runs/${id}`)).body as ReportRunDto;
      return r.status === 'done' || r.status === 'failed';
    }, 30_000);
    return r!;
  };
  const sleepers = async () =>
    Number(
      (
        await pg.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid()
              AND query LIKE '%pg_sleep(30)%'`,
        )
      ).rows[0].n,
    );

  const node = (
    id: string,
    parentId: string | null,
    kind: string,
    name: string,
    extra: Record<string, unknown> = {},
  ) => ({ id, parentId, kind, name, ...extra });
  const TREE = [
    node('plant', null, 'site', 'Plant'),
    node('utility', 'plant', 'supply', 'Utility'),
    node('tx-1', 'utility', 'transformer', 'Transformer 1'),
    node('area-a', 'tx-1', 'area', 'Area A'),
    node('a-tot', 'area-a', 'meter', 'Area A total', { deviceId: 'd-atot', isTotal: true }),
    node('a1', 'area-a', 'meter', 'Meter a1', { deviceId: 'd-a1' }),
    node('weird', 'area-a', 'meter', '../x "y"', { deviceId: 'd-a2' }),
  ];

  beforeAll(async () => {
    fixture = await createFixture(pgAdminDsn);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    await pg.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await pg.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
         ('d-atot', 's1', 'Area A total', 'generic', 72, 'tcp1', true),
         ('d-a1', 's1', 'Meter a1', 'generic', 73, 'tcp1', true),
         ('d-a2', 's1', 'Meter a2', 'generic', 74, 'tcp1', true)`,
    );
    await pg.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT d, 'e_act_del', 'Wh', true FROM unnest(ARRAY['d-atot','d-a1','d-a2']) AS d`,
    );
    await pg.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2026-11-08T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + r.rate * i, 0
         FROM generate_series(0, 5760) AS i
         CROSS JOIN (VALUES ('d-atot', 60), ('d-a1', 30), ('d-a2', 20)) AS r(dev, rate)
         JOIN tag t ON t.device_id = r.dev AND t.key = 'e_act_del'`,
    );
    await pg.query(
      `SELECT ems_compute_energy('2026-11-08T00:00:00Z'::timestamptz, '2026-11-15T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d']) {
      await pg.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2026-12-15T00:00:00Z'::timestamptz)`,
      );
    }
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
      alarmEvalMs: 0,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const [name, role] of [
      ['viewerA', 'viewer'],
      ['viewerB', 'viewer'],
      ['engineer', 'engineer'],
      ['admin', 'admin'],
    ] as const) {
      const u = await users.create({
        username: name,
        displayName: name,
        role,
        passwordHash: '!',
      });
      ids[name] = u.id;
      tokens[name] = randomBytes(32).toString('base64url');
      await sessions.create({
        tokenHash: hashToken(tokens[name]!),
        userId: u.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        ip: null,
        userAgent: null,
      });
    }
    expect((await call('admin', 'GET', '/hierarchy?siteId=s1')).status).toBe(200);
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: {
        ...CSRF,
        'if-match': '0',
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${tokens.admin}`,
      },
      payload: JSON.stringify({ siteId: 's1', nodes: TREE }),
    });
    if (put.statusCode !== 200) throw new Error(put.body);

    // test hooks on the one ports object: a gate (holds every run), or a replacement for the first call
    ports = app.get(ReportPortsService);
    svc = app.get(ReportsService);
    const orig = ports.hierarchy.bind(ports);
    ports.hierarchy = async (siteId, signal) => {
      if (hierarchyOverride) return hierarchyOverride(signal);
      if (gate) await gate;
      return orig(siteId, signal);
    };
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await pg?.end();
    await fixture?.drop();
  });

  it('GET /reports/templates lists the six templates with csv, pdf and xlsx', async () => {
    const r = await call('viewerA', 'GET', '/reports/templates');
    expect(r.status).toBe(200);
    expect(r.body.map((t: { id: string }) => t.id)).toEqual([...REPORT_TEMPLATE_IDS]);
    for (const t of r.body) {
      expect(t.formats).toEqual(['csv', 'pdf', 'xlsx']);
      expect(t.retentionDays).toBe(90);
    }
  });

  it('a viewer runs and downloads their own run; the file headers carry the server-made name', async () => {
    const posted = await run('viewerA', { sources: [{ kind: 'node', id: 'weird' }] });
    expect(posted.status).toBe(202);
    expect(posted.body).toMatchObject({ requestedBy: ids.viewerA });
    expect(['queued', 'running']).toContain(posted.body.status);
    const done = await waitDone('viewerA', posted.body.id);
    expect(done.status).toBe('done');
    const f = await call('viewerA', 'GET', `/reports/runs/${done.id}/file`);
    expect(f.status).toBe(200);
    const name = done.fileName!;
    expect(name).toMatch(/^[a-z0-9.-]+$/);
    expect(f.headers['content-disposition']).toBe(
      `attachment; filename="${name}"; filename*=UTF-8''${name}`,
    );
    expect(f.headers['x-content-type-options']).toBe('nosniff');
    expect(f.headers['cache-control']).toBe('no-store');
    expect(String(f.headers['content-type'])).toMatch(/^text\/csv/);
    expect(f.raw.subarray(0, 3).equals(BOM)).toBe(true);
    // the node is named `../x "y"`: none of it reaches the file name
    expect(name).not.toMatch(/["/ ]/);
  });

  it('every template downloads as pdf and xlsx over HTTP (csv: the 24-run test below), with the right type, name and size (B-4)', async () => {
    const kinds = {
      pdf: [/^application\/pdf$/, (b: Buffer) => b.subarray(0, 5).toString('latin1') === '%PDF-'],
      xlsx: [
        /^application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet$/,
        (b: Buffer) => b.subarray(0, 2).toString('latin1') === 'PK',
      ],
    } as const;
    for (const template of REPORT_TEMPLATE_IDS) {
      for (const format of ['pdf', 'xlsx'] as const) {
        const posted = await run('viewerB', { template }, format);
        expect(posted.status).toBe(202);
        const done = await waitDone('viewerB', posted.body.id);
        expect({ template, format, status: done.status, error: done.error }).toEqual({
          template,
          format,
          status: 'done',
          error: null,
        });
        expect(done.fileName).toMatch(new RegExp(`^[a-z0-9.-]+\\.${format}$`));
        const f = await call('viewerB', 'GET', `/reports/runs/${done.id}/file`);
        expect(f.status).toBe(200);
        expect(String(f.headers['content-type'])).toMatch(kinds[format][0]);
        expect(f.headers['content-disposition']).toContain(`filename="${done.fileName}"`);
        expect(f.headers['cache-control']).toBe('no-store');
        expect(kinds[format][1](f.raw)).toBe(true);
        expect(f.raw.length).toBe(done.fileSize);
        expect(f.raw.length).toBeLessThanOrEqual(REPORT_MAX_FILE_BYTES);
      }
    }
  }, 120_000);

  it('lists: a viewer sees own runs only, an engineer sees all', async () => {
    const b = await run('viewerB');
    expect(b.status).toBe(202);
    await waitDone('viewerB', b.body.id);
    const mine = await call('viewerB', 'GET', '/reports/runs');
    expect(mine.body.every((r: ReportRunDto) => r.requestedBy === ids.viewerB)).toBe(true);
    const all = await call('engineer', 'GET', '/reports/runs?limit=100');
    const owners = new Set(all.body.map((r: ReportRunDto) => r.requestedBy));
    expect(owners.has(ids.viewerA) && owners.has(ids.viewerB)).toBe(true);
    expect((await call('viewerB', 'GET', '/reports/runs?limit=0')).status).toBe(400);
  });

  it('a run row stored with params {} gives 200 on the list and on the run, never a 500', async () => {
    const id = '00000000-0000-4000-8000-0000000000d1';
    await app.get(ReportRunRepository).create({
      id,
      siteId: 'plant',
      template: 'co2',
      format: 'csv',
      params: '{}',
      requestedBy: ids.viewerA!,
      requestedAt: new Date(),
    });
    const list = await call('viewerA', 'GET', '/reports/runs?limit=100');
    expect(list.status).toBe(200);
    expect(list.body.find((r: ReportRunDto) => r.id === id).params.period).toBe('custom');
    const one = await call('viewerA', 'GET', `/reports/runs/${id}`);
    expect(one.status).toBe(200);
    expect(one.body.params.template).toBe('co2');
  });

  it("existence leak: viewer B asking for viewer A's queued run gets 404 on the run and the file", async () => {
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    try {
      await run('viewerA'); // running (held by the gate)
      const queued = await run('viewerA');
      expect(queued.status).toBe(202);
      expect((await call('viewerB', 'GET', `/reports/runs/${queued.body.id}`)).status).toBe(404);
      expect((await call('viewerB', 'GET', `/reports/runs/${queued.body.id}/file`)).status).toBe(
        404,
      );
      expect((await call('viewerB', 'GET', '/reports/runs/nope/file')).status).toBe(404);
      expect((await call('viewerA', 'GET', `/reports/runs/${queued.body.id}/file`)).status).toBe(
        409,
      );
      // the first run is running, the second queued: both visible through GET
      const list = (await call('viewerA', 'GET', '/reports/runs?limit=2')).body as ReportRunDto[];
      expect(list.map((r) => r.status).sort()).toEqual(['queued', 'running']);
    } finally {
      release();
      gate = null;
    }
    await svc.idle();
  });

  it('a failing template gives failed with its text and a failed report_run audit row', async () => {
    hierarchyOverride = () => Promise.reject(new ReportError('Planned failure text'));
    let id: string;
    try {
      const r = await run('engineer');
      id = r.body.id;
      const done = await waitDone('engineer', id);
      expect(done).toMatchObject({ status: 'failed', error: 'Planned failure text' });
    } finally {
      hierarchyOverride = null;
    }
    const rows = (
      await app.get(AuditRepository).list({ actions: ['report_run'], limit: 200 })
    ).filter((a) => a.targetId === id);
    const outcomes = rows.map((a) => (a.detail as { outcome: string }).outcome).sort();
    expect(outcomes).toEqual(['failed', 'queued']);
    expect((await call('engineer', 'GET', `/reports/runs/${id}/file`)).status).toBe(404);
  });

  it('a 4th run for one user with 3 queued or running gets 429 with Retry-After', async () => {
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    try {
      for (let i = 0; i < 3; i++) expect((await run('viewerB')).status).toBe(202);
      const fourth = await run('viewerB');
      expect(fourth.status).toBe(429);
      expect(Number(fourth.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      release();
      gate = null;
    }
    await svc.idle();
  });

  it('hourly, 7 days, 200 sources is a 422 with the text and no run is created', async () => {
    const before = Number((await pg.query('SELECT count(*) AS n FROM app.report_run')).rows[0].n);
    const r = await run('viewerA', {
      sources: Array.from({ length: 200 }, (_, i) => ({ kind: 'device', id: `d-${i}` })),
      rollup: 'hour',
      from: '2026-11-01T00:00:00+05:00',
      to: '2026-11-08T00:00:00+05:00',
    });
    expect(r.status).toBe(422);
    expect(r.body.message).toBe(RUN_TOO_MANY_ROWS_TEXT);
    expect(Number((await pg.query('SELECT count(*) AS n FROM app.report_run')).rows[0].n)).toBe(
      before,
    );
    expect((await run('viewerA', {}, 'docx')).status).toBe(400);
    expect((await call('viewerA', 'POST', '/reports/runs', { params: {} })).status).toBe(400);
  });

  it('preview returns the model; a bad body is a 400; two running previews make a third a 429', async () => {
    const body = {
      template: 'energy_usage',
      sources: [],
      period: 'custom',
      from: '2026-11-10T00:00:00+05:00',
      to: '2026-11-12T00:00:00+05:00',
      rollup: 'day',
    };
    const ok = await call('viewerA', 'POST', '/reports/preview', body);
    expect(ok.status).toBe(200);
    expect(ok.body.table.rows).toHaveLength(2);
    // whole dates from midnight: the answer says so (F-1d)
    expect(ok.body.meta.periodNote).toContain('Days in this report run from midnight to midnight.');
    expect((await call('viewerA', 'POST', '/reports/preview', { template: 'nope' })).status).toBe(
      400,
    );

    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    try {
      const a = call('viewerA', 'POST', '/reports/preview', body);
      const b = call('viewerB', 'POST', '/reports/preview', body);
      await new Promise((r) => setTimeout(r, 300));
      const third = await call('engineer', 'POST', '/reports/preview', body);
      expect(third.status).toBe(429);
      expect(Number(third.headers['retry-after'])).toBeGreaterThan(0);
      release();
      gate = null;
      expect((await a).status).toBe(200);
      expect((await b).status).toBe(200);
    } finally {
      release();
      gate = null;
    }
  });

  describe.each([
    ['DbService', () => app.get(DbService)],
    ['AppDbService', () => app.get(AppDbService)],
  ] as const)('preview cancel through %s', (_name, pool) => {
    it('a preview over its time limit is a 422 and the database query is cancelled', async () => {
      expect(await sleepers()).toBe(0);
      svc.previewTimeoutMs = 1500;
      hierarchyOverride = (signal) =>
        withQuerySignal(signal, () => pool().query('SELECT pg_sleep(30)')) as Promise<never>;
      try {
        const p = call('viewerA', 'POST', '/reports/preview', {
          template: 'energy_usage',
          sources: [],
          period: 'custom',
          from: '2026-11-10T00:00:00+05:00',
          to: '2026-11-11T00:00:00+05:00',
        });
        await until(async () => (await sleepers()) === 1, 1400, 25); // it is running at the server
        const r = await p;
        expect(r.status).toBe(422);
        expect(r.body.message).toBe(PREVIEW_TOO_LARGE_TEXT);
        await until(async () => (await sleepers()) === 0, 5000, 50); // pg_stat_activity no longer shows it
      } finally {
        hierarchyOverride = null;
        svc.previewTimeoutMs = 10_000;
      }
    });
  });

  it('every template renders a CSV for one device and for a 3-level node, over 1 day and 1 month', async () => {
    const windows = {
      day: { from: '2026-11-10T00:00:00+05:00', to: '2026-11-11T00:00:00+05:00' },
      month: { from: '2026-11-01T00:00:00+05:00', to: '2026-12-01T00:00:00+05:00' },
    };
    const sources = {
      device: [{ kind: 'device', id: 'd-a1' }],
      node: [{ kind: 'node', id: 'tx-1' }], // tx-1 > area-a > meters
    };
    let n = 0;
    for (const template of REPORT_TEMPLATE_IDS)
      for (const s of Object.values(sources))
        for (const w of Object.values(windows)) {
          const who = n++ % 2 === 0 ? 'admin' : 'engineer'; // 20 runs a day per user
          const r = await run(who, { template, sources: s, period: 'custom', ...w });
          expect(r.status).toBe(202);
          const done = await waitDone(who, r.body.id);
          expect({ template, s, w, status: done.status, error: done.error }).toMatchObject({
            status: 'done',
          });
          const f = await call(who, 'GET', `/reports/runs/${done.id}/file`);
          expect(f.status).toBe(200);
          expect(f.raw.subarray(0, 3).equals(BOM)).toBe(true);
        }
    expect(n).toBe(24);
  }, 240_000);

  it('the restart sweep works through the module: a second app fails the runs a dead process left', async () => {
    const repo = app.get(ReportRunRepository);
    const mk = async (id: string, running: boolean) => {
      await repo.create({
        id,
        siteId: 's1',
        template: 'co2',
        format: 'csv',
        params: '{}',
        requestedBy: ids.viewerA!,
        requestedAt: new Date(),
      });
      if (running) await repo.markRunning(id, new Date());
    };
    await mk('00000000-0000-4000-8000-0000000000b1', false);
    await mk('00000000-0000-4000-8000-0000000000b2', true);
    const app2 = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
      alarmEvalMs: 0,
    });
    try {
      await app2.init();
      for (const id of [
        '00000000-0000-4000-8000-0000000000b1',
        '00000000-0000-4000-8000-0000000000b2',
      ])
        expect(await repo.get(id)).toMatchObject({ status: 'failed', error: RESTART_TEXT });
    } finally {
      await app2.close();
    }
  });
});

// ====================================================================================================== part 3

const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1')
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');

(mssqlAdminDsn ? describe : describe.skip)('report query cancel on SQL Server', () => {
  it('an aborted job cancels the running request at the server', async () => {
    const { createMssqlFixture } = await import('./mssql-fixture');
    const { MssqlAppDb, parseSqlServerUrl } = await import('../src/app-db/mssql-app-db');
    const sql = (await import('mssql')).default;
    const fx = await createMssqlFixture(mssqlAdminDsn!);
    const db = new MssqlAppDb(fx.dsn);
    const admin = new sql.ConnectionPool(parseSqlServerUrl(fx.adminDsn));
    await admin.connect();
    const running = async (): Promise<number> =>
      (
        await admin.request().query(
          `SELECT count(*) AS n FROM sys.dm_exec_requests r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) t
            WHERE t.text LIKE '%WAITFOR DELAY ''00:00:30''%' AND r.session_id <> @@SPID`,
        )
      ).recordset[0].n as number;
    try {
      const ac = new AbortController();
      const p = withQuerySignal(ac.signal, () => db.query("WAITFOR DELAY '00:00:30'"));
      const settled = p.then(
        () => 'done',
        (e: Error) => e.message,
      );
      await until(async () => (await running()) === 1, 5000, 50);
      ac.abort();
      expect(await settled).toMatch(/cancel/i);
      await until(async () => (await running()) === 0, 5000, 50);
    } finally {
      await admin.close();
      await db.onModuleDestroy();
      await fx.drop();
    }
  }, 60_000);
});
