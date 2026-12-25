import {
  DEFAULT_CALENDAR_RULE,
  REPORT_MAX_FILE_BYTES,
  type ReportParams,
} from '@qtech-ems/contracts';
import ExcelJS from 'exceljs';
import { xlsxRenderer } from './render/xlsx';
import { bigModel, mockupModel } from './report.fixtures';
import {
  REPORT_GENERIC_FAILURE_TEXT,
  REPORT_INVALID_MODEL_TEXT,
  REPORT_MAX_PENDING,
  REPORT_MAX_PER_USER_PER_DAY,
  REPORT_TIMEOUT_TEXT,
  STALE_RUN_TEXT,
  ReportRunner,
  type ReportAuditPort,
  type ReportFileResult,
  type ReportRunsPort,
} from './report-runner.service';
import {
  FORMAT_UNAVAILABLE_TEXT,
  RESTART_TEXT,
  PDF_ROW_CAP_TEXT,
  REPORT_PDF_MAX_ROWS,
  ROW_CAP_TEXT,
  SIZE_CAP_TEXT,
  ReportError,
  ReportRateLimitError,
  type ReportModel,
  type ReportRenderer,
  type ReportTemplate,
} from './report.model';
import { createReportRegistry } from './templates/registry';

const NOW = Date.parse('2026-12-09T10:00:00+05:00');

const params = (over: Partial<ReportParams> = {}): ReportParams => ({
  template: 'energy_usage',
  sources: [],
  period: 'today',
  rollup: 'day',
  compare: false,
  includeQuality: false,
  options: {},
  ...over,
});

interface Row {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string | null;
  file: ReportFileResult | null;
  userId: string;
  requestedAt: number;
}

class FakeRuns implements ReportRunsPort {
  rows = new Map<string, Row>();
  today = new Map<string, number>();
  swept = 0;
  countArgs: Date[] = [];
  /** Test hooks: a database that fails on these calls. */
  failMarkDone = false;
  failMarkFailed = false;
  private seq = 0;
  create(userId: string): Promise<string> {
    const id = `run-${++this.seq}`;
    this.rows.set(id, {
      id,
      status: 'queued',
      error: null,
      file: null,
      userId,
      requestedAt: Date.now(),
    });
    this.today.set(userId, (this.today.get(userId) ?? 0) + 1);
    return Promise.resolve(id);
  }
  markRunning(id: string): Promise<void> {
    this.rows.get(id)!.status = 'running';
    return Promise.resolve();
  }
  markDone(id: string, file: ReportFileResult): Promise<void> {
    if (this.failMarkDone) return Promise.reject(new Error('db blip'));
    Object.assign(this.rows.get(id)!, { status: 'done', file });
    return Promise.resolve();
  }
  log?: string[];
  markFailed(id: string, error: string): Promise<void> {
    if (this.failMarkFailed) return Promise.reject(new Error('db blip'));
    this.log?.push('markFailed');
    Object.assign(this.rows.get(id)!, { status: 'failed', error });
    return Promise.resolve();
  }
  countToday(userId: string, dayStart: Date): Promise<number> {
    this.countArgs.push(dayStart);
    return Promise.resolve(this.today.get(userId) ?? 0);
  }
  listUnfinishedBefore(cutoff: Date, limit: number): Promise<{ id: string }[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter(
          (r) =>
            (r.status === 'queued' || r.status === 'running') && r.requestedAt < cutoff.getTime(),
        )
        .slice(0, limit),
    );
  }
  sweepInterrupted(error: string): Promise<number> {
    let n = 0;
    for (const r of this.rows.values())
      if (r.status === 'queued' || r.status === 'running') {
        Object.assign(r, { status: 'failed', error });
        n++;
      }
    this.swept = n;
    return Promise.resolve(n);
  }
}

class FakeAudit implements ReportAuditPort {
  log?: string[];
  rows: Parameters<ReportAuditPort['recordRunFailed']>[0][] = [];
  recordRunFailed(e: Parameters<ReportAuditPort['recordRunFailed']>[0]): Promise<void> {
    this.log?.push('recordRunFailed');
    this.rows.push(e);
    return Promise.resolve();
  }
}

interface Gate {
  promise: Promise<void>;
  open: () => void;
}
const gate = (): Gate => {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
};

function setup(
  build?: ReportTemplate['build'],
  extra: {
    renderers?: Record<string, ReportRenderer>;
    ports?: ConstructorParameters<typeof ReportRunner>[0]['ports'];
  } = {},
) {
  const runs = new FakeRuns();
  const audit = new FakeAudit();
  const template: ReportTemplate = {
    id: 'energy_usage',
    label: 'Energy Usage',
    description: 'd',
    build: build ?? (() => Promise.resolve(mockupModel())),
  };
  const runner = new ReportRunner({
    runs,
    audit,
    registry: createReportRegistry([template]),
    ports: { now: () => Date.now() },
    ...extra,
  });
  const submit = (
    user = 'u1',
    format: 'csv' | 'pdf' | 'xlsx' = 'csv',
    p: ReportParams = params(),
  ) =>
    runner.submit({ requester: { id: user, name: user }, params: p, format }, () =>
      runs.create(user),
    );
  return { runs, audit, runner, submit };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'nextTick'] });
});
afterEach(() => {
  jest.useRealTimers();
});

describe('ReportRunner', () => {
  it('moves a run queued, running, done and stores a server-named CSV', async () => {
    const g = gate();
    const seen: string[] = [];
    const { runs, runner, submit } = setup(async () => {
      await g.promise;
      return mockupModel();
    });
    const id = await submit();
    expect(runs.rows.get(id)!.status).toBe('running');
    seen.push(runs.rows.get(id)!.status);
    g.open();
    await runner.idle();
    const row = runs.rows.get(id)!;
    expect(row.status).toBe('done');
    expect(row.file!.fileName).toBe('energy-usage-2026-12-09.csv');
    expect(row.file!.fileSize).toBe(row.file!.bytes.length);
    expect(row.file!.bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
  });

  it('names a preset run between 00:00 and 06:00 by the production day still running (F-1c)', async () => {
    jest.setSystemTime(Date.parse('2026-12-10T03:00:00+05:00'));
    const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
    const { runs, runner, submit } = setup(undefined, {
      ports: { now: () => Date.now(), productionCut: () => Promise.resolve(cut) },
    });
    const id = await submit();
    await runner.idle();
    expect(runs.rows.get(id)!.file!.fileName).toBe('energy-usage-2026-12-09.csv');
  });

  it('runs one at a time, in the order submitted', async () => {
    const gates = [gate(), gate(), gate()];
    const events: string[] = [];
    let n = 0;
    const { runner, submit } = setup(async () => {
      const i = n++;
      events.push(`start ${i}`);
      await gates[i]!.promise;
      events.push(`end ${i}`);
      return mockupModel();
    });
    await submit('a');
    await submit('b');
    await submit('c');
    await Promise.resolve();
    expect(events).toEqual(['start 0']);
    gates[0]!.open();
    gates[1]!.open();
    gates[2]!.open();
    await runner.idle();
    expect(events).toEqual(['start 0', 'end 0', 'start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('fails a run that takes over 60 s, with its text, and writes one failed audit row', async () => {
    let signal: AbortSignal | undefined;
    const { runs, audit, runner, submit } = setup((_p, _q, s) => {
      signal = s;
      return new Promise<ReportModel>(() => undefined); // never finishes
    });
    const id = await submit('u1');
    await jest.advanceTimersByTimeAsync(59_999);
    expect(runs.rows.get(id)!.status).toBe('running');
    await jest.advanceTimersByTimeAsync(1);
    expect(runs.rows.get(id)).toMatchObject({ status: 'failed', error: REPORT_TIMEOUT_TEXT });
    await jest.advanceTimersByTimeAsync(60_000); // the never-ending build is given up on after 2x
    await runner.idle();
    expect(signal!.aborted).toBe(true);
    expect(audit.rows).toEqual([
      {
        runId: id,
        requester: { id: 'u1', name: 'u1' },
        template: 'energy_usage',
        format: 'csv',
        error: REPORT_TIMEOUT_TEXT,
      },
    ]);
  });

  it('writes the failed audit row before marking the run failed', async () => {
    const { runs, audit, runner, submit } = setup(() =>
      Promise.reject(new ReportError('No data for this period.')),
    );
    const log: string[] = [];
    runs.log = log;
    audit.log = log;
    await submit('u1');
    await runner.idle();
    expect(log).toEqual(['recordRunFailed', 'markFailed']);
  });

  it('keeps going after a failed run', async () => {
    let n = 0;
    const { runs, audit, runner, submit } = setup(() => {
      if (n++ === 0) return Promise.reject(new ReportError('No data for this period.'));
      return Promise.resolve(mockupModel());
    });
    const a = await submit('u1');
    const b = await submit('u2');
    await runner.idle();
    expect(runs.rows.get(a)).toMatchObject({ status: 'failed', error: 'No data for this period.' });
    expect(runs.rows.get(b)!.status).toBe('done');
    expect(audit.rows).toHaveLength(1);
  });

  it('raises the 429 error for a 4th run of a user with 2 queued and 1 running', async () => {
    const g = gate();
    const { runs, runner, submit } = setup(async () => {
      await g.promise;
      return mockupModel();
    });
    await submit('u1');
    await submit('u1');
    await submit('u1');
    const err = await submit('u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReportRateLimitError);
    expect((err as ReportRateLimitError).status).toBe(429);
    expect((err as ReportRateLimitError).retryAfterSeconds).toBeGreaterThan(0);
    expect(runs.rows.size).toBe(3); // no row for the refused run
    // another user is not affected
    await expect(submit('u2')).resolves.toBeDefined();
    g.open();
    await runner.idle();
    // the slots are free again
    await expect(submit('u1')).resolves.toBeDefined();
    await runner.idle();
  });

  it('caps the pending runs of all users at 20', async () => {
    const g = gate();
    const { runner, submit } = setup(async () => {
      await g.promise;
      return mockupModel();
    });
    for (let i = 0; i < REPORT_MAX_PENDING; i++) await submit(`u${Math.floor(i / 3)}`);
    await expect(submit('u9')).rejects.toBeInstanceOf(ReportRateLimitError);
    g.open();
    await runner.idle();
  });

  it('does not let two parallel requests take the last slot of a user', async () => {
    const g = gate();
    const { runs, runner, submit } = setup(async () => {
      await g.promise;
      return mockupModel();
    });
    await submit('u1');
    await submit('u1');
    const results = await Promise.allSettled([submit('u1'), submit('u1')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(runs.rows.size).toBe(3);
    g.open();
    await runner.idle();
  });

  it('raises the 429 error for the 21st run of a PKT day, with the seconds to midnight', async () => {
    const { runs, runner, submit } = setup();
    runs.today.set('u1', REPORT_MAX_PER_USER_PER_DAY - 1);
    await submit('u1');
    await runner.idle();
    const err = await submit('u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReportRateLimitError);
    expect(runs.countArgs.map((d) => d.toISOString())).toEqual(
      Array(2).fill(new Date('2026-12-09T00:00:00+05:00').toISOString()),
    );
    // 10:00 PKT: 14 h to the next site midnight
    expect((err as ReportRateLimitError).retryAfterSeconds).toBe(14 * 3600);
    expect(runs.rows.size).toBe(1);
  });

  it('releases the slot when the row cannot be created', async () => {
    const { runner, runs } = setup();
    for (let i = 0; i < 5; i++)
      await expect(
        runner.submit(
          { requester: { id: 'u1', name: 'u1' }, params: params(), format: 'csv' },
          () => Promise.reject(new Error('db down')),
        ),
      ).rejects.toThrow('db down');
    await expect(
      runner.submit({ requester: { id: 'u1', name: 'u1' }, params: params(), format: 'csv' }, () =>
        runs.create('u1'),
      ),
    ).resolves.toBe('run-1');
    await runner.idle();
  });

  it('fails a PDF over 2 000 rows with the use-Excel text, and still builds Excel and CSV (answer 17)', async () => {
    const stub = (format: 'pdf' | 'csv') => ({
      format,
      contentType: 'x/x',
      extension: format,
      render: () => Promise.resolve(Buffer.from('x')),
    });
    const { runs, runner, submit } = setup(
      () => Promise.resolve(bigModel(REPORT_PDF_MAX_ROWS + 1)),
      { renderers: { pdf: stub('pdf'), csv: stub('csv') } },
    );
    const pdf = await submit('u1', 'pdf');
    await runner.idle();
    expect(runs.rows.get(pdf)).toMatchObject({ status: 'failed', error: PDF_ROW_CAP_TEXT });
    expect(PDF_ROW_CAP_TEXT).toContain('Use Excel or CSV');
    const csv = await submit('u1', 'csv');
    await runner.idle();
    expect(runs.rows.get(csv)!.status).toBe('done');
  });

  it('accepts a PDF of exactly 2 000 rows (the cap is 2 000, not 2 001)', async () => {
    expect(REPORT_PDF_MAX_ROWS).toBe(2000);
    const { runs, runner, submit } = setup(() => Promise.resolve(bigModel(2000)), {
      renderers: {
        pdf: {
          format: 'pdf',
          contentType: 'x/x',
          extension: 'pdf',
          render: () => Promise.resolve(Buffer.from('x')),
        },
      },
    });
    const id = await submit('u1', 'pdf');
    await runner.idle();
    expect(runs.rows.get(id)!.status).toBe('done');
  });

  it('fails a model with 10 001 rows with the row-cap text, and accepts 10 000', async () => {
    let rows = 10_001;
    const { runs, runner, submit } = setup(() => Promise.resolve(bigModel(rows)));
    const a = await submit();
    await runner.idle();
    expect(runs.rows.get(a)).toMatchObject({ status: 'failed', error: ROW_CAP_TEXT });
    expect(ROW_CAP_TEXT).toBe(
      'This report has more than 10 000 rows. Choose a shorter period, a coarser rollup or fewer sources.',
    );
    rows = 10_000;
    const b = await submit();
    await runner.idle();
    expect(runs.rows.get(b)!.status).toBe('done');
  });

  it.each(['pdf', 'xlsx'] as const)(
    'fails a %s file over 20 MiB with the size text too',
    async (format) => {
      const big: ReportRenderer = {
        format,
        contentType: 'application/octet-stream',
        extension: format,
        render: () => Promise.resolve(Buffer.alloc(REPORT_MAX_FILE_BYTES + 1)),
      };
      const { runs, runner, submit } = setup(undefined, { renderers: { [format]: big } });
      const id = await submit('u1', format as 'pdf');
      await runner.idle();
      expect(runs.rows.get(id)).toMatchObject({ status: 'failed', error: SIZE_CAP_TEXT });
    },
  );

  it('fails a file over 20 MiB with the size text', async () => {
    const big: ReportRenderer = {
      format: 'csv',
      contentType: 'text/csv',
      extension: 'csv',
      render: () => Promise.resolve(Buffer.alloc(REPORT_MAX_FILE_BYTES + 1)),
    };
    const { runs, runner, submit } = setup(undefined, { renderers: { csv: big } });
    const id = await submit();
    await runner.idle();
    expect(runs.rows.get(id)).toMatchObject({ status: 'failed', error: SIZE_CAP_TEXT });
    expect(SIZE_CAP_TEXT).toBe(
      'The file is larger than 20 MB. Choose a shorter period or fewer sources.',
    );
  });

  it('accepts a file of exactly 20 MiB', async () => {
    const ok: ReportRenderer = {
      format: 'csv',
      contentType: 'text/csv',
      extension: 'csv',
      render: () => Promise.resolve(Buffer.alloc(REPORT_MAX_FILE_BYTES)),
    };
    const { runs, runner, submit } = setup(undefined, { renderers: { csv: ok } });
    const id = await submit();
    await runner.idle();
    expect(runs.rows.get(id)!.status).toBe('done');
  });

  it('fails a format with no renderer (the runner default is csv only) before building anything', async () => {
    const build = jest.fn(() => Promise.resolve(mockupModel()));
    const { runs, audit, runner, submit } = setup(build);
    const id = await submit('u1', 'pdf');
    await runner.idle();
    expect(runs.rows.get(id)).toMatchObject({ status: 'failed', error: FORMAT_UNAVAILABLE_TEXT });
    expect(build).not.toHaveBeenCalled();
    expect(audit.rows).toHaveLength(1);
  });

  it('fails a stub template with its 422 text', async () => {
    const { runs, runner } = setup();
    const id = await runner.submit(
      {
        requester: { id: 'u1', name: 'u1' },
        params: params({ template: 'co2' }),
        format: 'csv',
      },
      () => runs.create('u1'),
    );
    await runner.idle();
    expect(runs.rows.get(id)).toMatchObject({
      status: 'failed',
      error: 'The CO2 report is not available yet.',
    });
  });

  it('yields to the event loop between the build step and the render step', async () => {
    const order: string[] = [];
    const runs = new FakeRuns();
    const r: ReportRenderer = {
      format: 'csv',
      contentType: 'text/csv',
      extension: 'csv',
      render: () => {
        order.push('render');
        return Promise.resolve(Buffer.from('x'));
      },
    };
    const runner = new ReportRunner({
      runs,
      audit: new FakeAudit(),
      registry: createReportRegistry([
        {
          id: 'energy_usage',
          label: 'E',
          description: 'd',
          build: () => {
            order.push('build');
            return Promise.resolve(mockupModel());
          },
        },
      ]),
      ports: { now: () => Date.now() },
      renderers: { csv: r },
      yieldToLoop: () => {
        order.push('yield');
        return Promise.resolve();
      },
    });
    await runner.submit(
      { requester: { id: 'u', name: 'u' }, params: params(), format: 'csv' },
      () => runs.create('u'),
    );
    await runner.idle();
    expect(order).toEqual(['build', 'yield', 'render']);
  });

  it('stores a fixed text for a non-ReportError and keeps the raw message out of the row and the audit', async () => {
    const { runs, audit, runner, submit } = setup(() =>
      Promise.reject(new Error('connect ECONNREFUSED db-host.internal:5432 relation "app.x"')),
    );
    const id = await submit();
    await runner.idle();
    expect(runs.rows.get(id)).toMatchObject({
      status: 'failed',
      error: REPORT_GENERIC_FAILURE_TEXT,
    });
    expect(REPORT_GENERIC_FAILURE_TEXT).toBe(
      'The report failed. Try again or contact the administrator.',
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.error).toBe(REPORT_GENERIC_FAILURE_TEXT);
    expect(JSON.stringify([...runs.rows.values(), ...audit.rows])).not.toContain('db-host');
  });

  it('lets exactly one of 3 parallel requests through at 19 runs today', async () => {
    const { runs, runner, submit } = setup();
    runs.today.set('u1', REPORT_MAX_PER_USER_PER_DAY - 1);
    const results = await Promise.allSettled([submit('u1'), submit('u1'), submit('u1')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(2);
    for (const r of refused)
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(ReportRateLimitError);
    expect(runs.rows.size).toBe(1);
    await runner.idle();
  });

  it('keeps the queue busy while a timed-out build that ignores its signal is still running', async () => {
    const started: string[] = [];
    let release!: () => void;
    let n = 0;
    const { runs, runner, submit } = setup(() => {
      const i = n++;
      started.push(`job${i}`);
      if (i === 0)
        return new Promise<ReportModel>((r) => {
          release = () => r(mockupModel());
        }); // ignores the signal
      return Promise.resolve(mockupModel());
    });
    const a = await submit('u1');
    const b = await submit('u2');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(runs.rows.get(a)).toMatchObject({ status: 'failed', error: REPORT_TIMEOUT_TEXT });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(started).toEqual(['job0']); // job1 has not started beside the still-running build
    release();
    await jest.advanceTimersByTimeAsync(0);
    await runner.idle();
    expect(started).toEqual(['job0', 'job1']);
    expect(runs.rows.get(a)!.status).toBe('failed'); // a late result never overwrites the failure
    expect(runs.rows.get(b)!.status).toBe('done');
  });

  it('moves on after twice the timeout when a build never settles', async () => {
    const started: string[] = [];
    let n = 0;
    const { runs, runner, submit } = setup(() => {
      started.push(`job${n}`);
      if (n++ === 0) return new Promise<ReportModel>(() => undefined);
      return Promise.resolve(mockupModel());
    });
    await submit('u1');
    const b = await submit('u2');
    await jest.advanceTimersByTimeAsync(119_999);
    expect(started).toEqual(['job0']);
    await jest.advanceTimersByTimeAsync(1);
    await runner.idle();
    expect(started).toEqual(['job0', 'job1']);
    expect(runs.rows.get(b)!.status).toBe('done');
  });

  it('fails a model with a non-finite number with a fixed text', async () => {
    const bad = mockupModel();
    bad.table.rows = [['x', Number.NaN]];
    const { runs, runner, submit } = setup(() => Promise.resolve(bad));
    const id = await submit();
    await runner.idle();
    expect(runs.rows.get(id)).toMatchObject({ status: 'failed', error: REPORT_INVALID_MODEL_TEXT });
  });

  it('sweeps queued and running runs to failed at start', async () => {
    const { runs, runner } = setup();
    const a = await runs.create('u1');
    const b = await runs.create('u2');
    runs.rows.get(b)!.status = 'running';
    const c = await runs.create('u3');
    runs.rows.get(c)!.status = 'done';
    expect(await runner.start()).toBe(2);
    expect(runs.rows.get(a)).toMatchObject({ status: 'failed', error: RESTART_TEXT });
    expect(runs.rows.get(b)).toMatchObject({ status: 'failed', error: RESTART_TEXT });
    expect(runs.rows.get(c)!.status).toBe('done');
    expect(RESTART_TEXT).toBe('Interrupted by an API restart. Run it again.');
  });
});

describe('ReportRunner.reconcile (stale runs)', () => {
  const HALF_HOUR = 30 * 60_000;

  it('fails a run left running after the database failed twice, once it is older than the limit', async () => {
    const { runs, runner, submit } = setup();
    runs.failMarkDone = true;
    runs.failMarkFailed = true;
    const id = await submit();
    await runner.idle();
    expect(runs.rows.get(id)!.status).toBe('running'); // stuck: neither mark worked
    runs.failMarkDone = false;
    runs.failMarkFailed = false;
    expect(await runner.reconcile()).toBe(0); // too recent: a live run could be this old
    expect(runs.rows.get(id)!.status).toBe('running');
    jest.setSystemTime(NOW + HALF_HOUR);
    expect(await runner.reconcile()).toBe(1);
    expect(runs.rows.get(id)).toMatchObject({ status: 'failed', error: STALE_RUN_TEXT });
    expect(await runner.reconcile()).toBe(0);
  });

  it('never touches a run this runner is still working on, however old its row looks', async () => {
    const g = gate();
    const { runs, runner, submit } = setup(async () => {
      await g.promise;
      return mockupModel();
    });
    const id = await submit();
    jest.setSystemTime(NOW + HALF_HOUR); // timers are fake: the 60 s timeout does not fire
    expect(await runner.reconcile()).toBe(0);
    expect(runs.rows.get(id)!.status).toBe('running');
    g.open();
    await runner.idle();
    expect(runs.rows.get(id)!.status).toBe('done');
  });
});

describe('ReportRunner: the stored file says that its days run from midnight (F-1d)', () => {
  it('writes the line into a Last 30 Days workbook', async () => {
    const { runs, runner, submit } = setup(undefined, {
      renderers: { xlsx: xlsxRenderer },
      ports: {
        now: () => Date.now(),
        productionCut: async () => ({ rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' }),
      } as never,
    });
    const id = await submit('u1', 'xlsx', params({ period: 'last_30d' }));
    await runner.idle();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(runs.rows.get(id)!.file!.bytes as unknown as ExcelJS.Buffer);
    const cells: unknown[] = [];
    wb.getWorksheet('Report')!.eachRow((r) => cells.push(r.getCell(2).value));
    expect(cells.join(' ')).toContain('Days in this report run from midnight to midnight.');
  });
});
